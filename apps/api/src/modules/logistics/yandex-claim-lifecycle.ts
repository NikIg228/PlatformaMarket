import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  finishedClaimStatuses, yandexClaimObservationSchema,
  type ClaimActor, type ClaimObservation, type ClaimOperation, type ClaimRow,
  type YandexClaimProvider, type YandexClaimStore,
} from './yandex-claim-state';

export type DispatchApproval = {
  conditionsHash: string;
  amountMinor: string;
  // Supplied by a trusted order/payment policy, never directly from an HTTP body.
  guaranteedUntil: Date;
  paid: boolean;
  readyToShip: boolean;
};
type ApprovalReader = (row: ClaimRow) => Promise<DispatchApproval | null>;

export class YandexClaimLifecycle {
  constructor(
    private readonly store: YandexClaimStore,
    private readonly provider: YandexClaimProvider,
    private readonly approval: ApprovalReader,
    private readonly clock = () => new Date(),
  ) {}

  private async owned(id: string, actor: ClaimActor) {
    if (!actor.actorId || !actor.organizationId) throw new NotFoundException('Delivery not found');
    const row = await this.store.get(id, actor.organizationId);
    if (!row) throw new NotFoundException('Delivery not found');
    return row;
  }

  async synchronize(id: string, actor: ClaimActor) {
    const row = await this.owned(id, actor);
    if (row.observation && finishedClaimStatuses.has(row.observation.status)) return row;
    // CREATE recovery always replays the persisted request_id and immutable body.
    return this.run(row, row.observation ? 'INFO' : 'CREATE', actor);
  }

  async accept(id: string, actor: ClaimActor) {
    const row = await this.owned(id, actor);
    if (row.state === 'UNKNOWN' || row.state === 'PENDING') {
      throw new ConflictException('Сначала обновите статус доставки.');
    }
    const observed = row.observation;
    if (observed?.status !== 'ready_for_approval' || !observed.offer) {
      throw new ConflictException('Заявка ещё не готова к подтверждению.');
    }
    const approval = await this.approval(row);
    const now = this.clock().getTime();
    if (!approval?.paid || !approval.readyToShip || approval.conditionsHash !== row.conditionsHash
      || approval.amountMinor !== observed.offer.amountMinor
      || !Number.isFinite(approval.guaranteedUntil.getTime()) || approval.guaranteedUntil.getTime() <= now
      || Date.parse(observed.offer.validUntil) <= now) {
      throw new ConflictException('Условия доставки изменились или не подтверждены. Обновите расчёт.');
    }
    return this.run(row, 'ACCEPT', actor);
  }

  async cancel(id: string, actor: ClaimActor) {
    const row = await this.owned(id, actor);
    if (row.observation && finishedClaimStatuses.has(row.observation.status)) return row;
    if (row.state !== 'SYNCED' || !row.observation) {
      throw new ConflictException('Сначала обновите статус доставки.');
    }
    let terms: 'free' | 'paid' | 'unavailable';
    try { terms = await this.provider.cancellation(row.observation.id); }
    catch { throw new ServiceUnavailableException('Не удалось проверить условия отмены. Повторите попытку позже.'); }
    if (terms !== 'free') throw new ConflictException(terms === 'paid'
      ? 'Отмена стала платной. Обратитесь в поддержку.' : 'Отмена недоступна. Обратитесь в поддержку.');
    // Send free explicitly: a price change between cancel-info and cancel must fail.
    return this.run(row, 'CANCEL', actor);
  }

  private async run(row: ClaimRow, operation: ClaimOperation, actor: ClaimActor): Promise<ClaimRow> {
    const claimed = await this.store.claim(row, operation, actor, this.clock());
    if (!claimed) return this.owned(row.id, actor);
    let observation: ClaimObservation;
    try {
      const previous = claimed.observation;
      const response = operation === 'CREATE' ? await this.provider.create(claimed.requestId, claimed.request)
        : operation === 'INFO' ? await this.provider.info(previous!.id)
        : operation === 'ACCEPT' ? await this.provider.accept(previous!.id, previous!.version)
        : await this.provider.cancel(previous!.id, previous!.version, 'free');
      observation = yandexClaimObservationSchema.parse(response);
      if (previous && (observation.id !== previous.id || observation.version < previous.version)) {
        throw new Error('Mismatched claim response');
      }
    } catch {
      // A transport/parse failure does not prove the remote mutation failed.
      return await this.store.finish(claimed, null, actor) ?? this.owned(row.id, actor);
    }
    return await this.store.finish(claimed, observation, actor) ?? this.owned(row.id, actor);
  }
}

import type { YandexClaimLifecycle } from './yandex-claim-lifecycle';

export type RecoveryCandidate = { id: string; organizationId: string };
export interface YandexRecoverySource {
  recoverable(now: Date, limit: number): Promise<RecoveryCandidate[]>;
}

/** One bounded worker tick. Scheduling does not authorize accept or cancellation. */
export class YandexClaimRecovery {
  private running = false;
  constructor(
    private readonly source: YandexRecoverySource,
    private readonly lifecycle: Pick<YandexClaimLifecycle, 'synchronize'>,
    private readonly serviceActorId: string,
    private readonly clock = () => new Date(),
  ) {}

  async tick() {
    if (this.running) return { processed: 0, failed: 0, skipped: true };
    if (!this.serviceActorId) throw new Error('Recovery service actor is required');
    this.running = true;
    let processed = 0, failed = 0;
    try {
      const candidates = await this.source.recoverable(this.clock(), 25);
      for (const candidate of candidates.slice(0, 25)) {
        try {
          const row = await this.lifecycle.synchronize(candidate.id, {
            actorId: this.serviceActorId, organizationId: candidate.organizationId,
          });
          processed++;
          if (row.state === 'UNKNOWN') failed++;
        } catch { failed++; }
      }
      return { processed, failed, skipped: false };
    } finally { this.running = false; }
  }
}

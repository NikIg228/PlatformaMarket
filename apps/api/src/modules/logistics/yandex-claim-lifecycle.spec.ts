import { describe, expect, it, vi } from 'vitest';
import { YandexClaimLifecycle, type DispatchApproval } from './yandex-claim-lifecycle';
import { DisabledYandexClaimProvider, type ClaimObservation, type ClaimRow, type YandexClaimStore } from './yandex-claim-state';

const now = new Date('2026-11-23T12:00:00Z');
const actor = { organizationId: 'supplier', actorId: 'owner' };
const observation: ClaimObservation = { id: 'a'.repeat(32), version: 1, status: 'ready_for_approval',
  offer: { amountMinor: '123456', currency: 'KZT', validUntil: '2026-11-23T12:10:00Z' } };

function setup(initial?: Partial<ClaimRow>) {
  let row: ClaimRow = { id: 'attempt', orderId: 'order', warehouseId: 'warehouse', organizationId: actor.organizationId,
    requestId: 'stable-request', requestHash: 'body-hash', conditionsHash: 'conditions', request: { immutable: true },
    state: 'PREPARED', operation: null, observation: null, version: 0, leaseUntil: null, updatedAt: now, ...initial };
  const store: YandexClaimStore = {
    get: async (id, org) => id === row.id && org === row.organizationId ? structuredClone(row) : null,
    claim: async (prior, operation, _actor, time) => {
      if (prior.version !== row.version || (row.leaseUntil && row.leaseUntil > time)) return null;
      row = { ...row, version: row.version + 1, operation, state: 'PENDING', leaseUntil: new Date(time.getTime() + 60000) };
      return structuredClone(row);
    },
    finish: async (prior, result) => {
      if (prior.version !== row.version) return null;
      row = { ...row, version: row.version + 1, observation: result ?? row.observation,
        state: result ? 'SYNCED' : 'UNKNOWN', leaseUntil: null };
      return structuredClone(row);
    },
  };
  const provider = { create: vi.fn().mockResolvedValue(observation), info: vi.fn().mockResolvedValue(observation),
    accept: vi.fn().mockResolvedValue({ ...observation, status: 'accepted' }),
    cancellation: vi.fn().mockResolvedValue('free'), cancel: vi.fn().mockResolvedValue({ ...observation, status: 'cancelled' }) };
  const approval = vi.fn<() => Promise<DispatchApproval | null>>().mockResolvedValue({ conditionsHash: 'conditions',
    amountMinor: '123456', paid: true, readyToShip: true, guaranteedUntil: new Date('2026-11-23T13:00:00Z') });
  let time = now;
  const service = new YandexClaimLifecycle(store, provider, approval, () => time);
  return { service, store, provider, approval, read: () => row, advance: () => { time = new Date(time.getTime() + 61000); } };
}

describe('Yandex isolated claim lifecycle', () => {
  it('persists UNKNOWN then recovers CREATE with the exact same identity and body', async () => {
    const x = setup(); x.provider.create.mockRejectedValueOnce(new Error('lost response and secret'));
    expect((await x.service.synchronize('attempt', actor)).state).toBe('UNKNOWN');
    expect((await x.service.synchronize('attempt', actor)).state).toBe('SYNCED');
    expect(x.provider.create.mock.calls).toEqual([['stable-request', { immutable: true }], ['stable-request', { immutable: true }]]);
    expect(JSON.stringify(x.read())).not.toContain('secret');
  });
  it('only one concurrent caller creates a claim', async () => {
    const x = setup(); await Promise.all([x.service.synchronize('attempt', actor), x.service.synchronize('attempt', actor)]);
    expect(x.provider.create).toHaveBeenCalledTimes(1);
  });
  it('leases expire and late responses cannot overwrite a newer result', async () => {
    const x = setup(); let release!: (o: ClaimObservation) => void;
    x.provider.create.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const pending = x.service.synchronize('attempt', actor);
    await vi.waitFor(() => expect(x.provider.create).toHaveBeenCalledTimes(1));
    x.advance(); await x.service.synchronize('attempt', actor);
    release({ ...observation, status: 'new' });
    expect((await pending).observation?.status).toBe('ready_for_approval');
    expect(x.provider.create.mock.calls[0]).toEqual(x.provider.create.mock.calls[1]);
  });
  it('denies another tenant before any provider request', async () => {
    const x = setup();
    for (const action of ['synchronize', 'accept', 'cancel'] as const) {
      await expect(x.service[action]('attempt', { ...actor, organizationId: 'foreign' })).rejects.toThrow('not found');
    }
    for (const mock of Object.values(x.provider)) expect(mock).not.toHaveBeenCalled();
  });
  it.each(['paid', 'ready', 'hash', 'amount', 'guarantee', 'offer'])('blocks acceptance when %s is invalid', async issue => {
    const x = setup({ state: 'SYNCED', observation: structuredClone(observation) });
    const a: DispatchApproval = { conditionsHash: 'conditions', amountMinor: '123456', paid: true, readyToShip: true,
      guaranteedUntil: new Date('2026-11-23T13:00:00Z') };
    if (issue === 'paid') a.paid = false;
    if (issue === 'ready') a.readyToShip = false;
    if (issue === 'hash') a.conditionsHash = 'changed';
    if (issue === 'amount') a.amountMinor = '123457';
    if (issue === 'guarantee') a.guaranteedUntil = now;
    if (issue === 'offer') x.read().observation!.offer!.validUntil = now.toISOString();
    x.approval.mockResolvedValue(a);
    await expect(x.service.accept('attempt', actor)).rejects.toThrow(); expect(x.provider.accept).not.toHaveBeenCalled();
  });
  it('reconciles a lost ACCEPT using INFO, never automatically repeats ACCEPT', async () => {
    const x = setup({ state: 'SYNCED', observation }); x.provider.accept.mockRejectedValueOnce(new Error('timeout'));
    expect((await x.service.accept('attempt', actor)).state).toBe('UNKNOWN');
    await expect(x.service.accept('attempt', actor)).rejects.toThrow('обновите');
    x.provider.info.mockResolvedValue({ ...observation, status: 'performer_lookup' });
    expect((await x.service.synchronize('attempt', actor)).observation?.status).toBe('performer_lookup');
    expect(x.provider.accept).toHaveBeenCalledTimes(1); expect(x.provider.create).not.toHaveBeenCalled();
  });
  it.each([
    ['performer_lookup', 'performer_found', 'pickuped', 'delivered', 'delivered_finish'],
    ['performer_found', 'pickuped', 'returning', 'returned', 'returned_finish'],
  ] as const)('preserves one claim through an accepted delivery or return journey: %j', async (...statuses) => {
    const x = setup(); await x.service.synchronize('attempt', actor);
    expect((await x.service.accept('attempt', actor)).observation?.status).toBe('accepted');
    for (const status of statuses) {
      x.provider.info.mockResolvedValue({ ...observation, status });
      expect((await x.service.synchronize('attempt', actor)).observation?.status).toBe(status);
    }
    const calls = x.provider.info.mock.calls.length;
    await x.service.synchronize('attempt', actor);
    expect(x.provider.info).toHaveBeenCalledTimes(calls);
    expect(x.provider.create).toHaveBeenCalledTimes(1); expect(x.provider.accept).toHaveBeenCalledTimes(1);
  });
  it.each(['paid', 'unavailable'])('does not cancel under %s terms', async terms => {
    const x = setup({ state: 'SYNCED', observation }); x.provider.cancellation.mockResolvedValue(terms);
    await expect(x.service.cancel('attempt', actor)).rejects.toThrow('поддержку'); expect(x.provider.cancel).not.toHaveBeenCalled();
  });
  it('sanitizes cancellation lookup errors without changing the saved claim', async () => {
    const x = setup({ state: 'SYNCED', observation });
    x.provider.cancellation.mockRejectedValue(new Error('secret provider response'));
    await expect(x.service.cancel('attempt', actor)).rejects.toThrow('Не удалось проверить');
    expect(x.read().state).toBe('SYNCED'); expect(x.provider.cancel).not.toHaveBeenCalled();
  });
  it('requests only free cancellation and reconciles an ambiguous response', async () => {
    const x = setup({ state: 'SYNCED', observation }); x.provider.cancel.mockRejectedValueOnce(new Error('lost response'));
    expect((await x.service.cancel('attempt', actor)).state).toBe('UNKNOWN');
    expect(x.provider.cancel).toHaveBeenCalledWith(observation.id, 1, 'free');
    await expect(x.service.cancel('attempt', actor)).rejects.toThrow('обновите');
    x.provider.info.mockResolvedValue({ ...observation, status: 'cancelled' });
    expect((await x.service.synchronize('attempt', actor)).observation?.status).toBe('cancelled');
    await x.service.cancel('attempt', actor); expect(x.provider.cancel).toHaveBeenCalledTimes(1);
  });
  it.each([{ id: 'b'.repeat(32) }, { version: 0 }, { status: 'unknown_future_status' }])('rejects contradictory provider observation %j', async change => {
    const x = setup({ state: 'SYNCED', observation }); x.provider.info.mockResolvedValue({ ...observation, ...change });
    const row = await x.service.synchronize('attempt', actor);
    expect(row.state).toBe('UNKNOWN'); expect(row.observation).toEqual(observation);
  });
  it('hard-disables every live claim operation', async () => {
    const provider = new DisabledYandexClaimProvider();
    for (const action of ['create', 'info', 'accept', 'cancellation', 'cancel'] as const) {
      await expect(provider[action]()).rejects.toThrow('YANDEX_CLAIMS_DISABLED');
    }
  });
});

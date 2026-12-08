import { describe, expect, it, vi } from 'vitest';
import { YandexClaimRecovery } from './yandex-claim-recovery';
import type { ClaimRow } from './yandex-claim-state';

describe('bounded Yandex reconciliation', () => {
  it('isolates failures, passes the owning tenant and never invokes dispatch', async () => {
    const source = { recoverable: vi.fn().mockResolvedValue([{ id: 'a', organizationId: 'one' }, { id: 'b', organizationId: 'two' }, { id: 'c', organizationId: 'three' }]) };
    const synchronize = vi.fn().mockRejectedValueOnce(new Error('database unavailable'))
      .mockResolvedValueOnce({ state: 'UNKNOWN' }).mockResolvedValueOnce({ state: 'SYNCED' });
    const clock = () => new Date('2026-11-23T12:00:00Z');
    expect(await new YandexClaimRecovery(source, { synchronize }, 'worker', clock).tick())
      .toEqual({ processed: 2, failed: 2, skipped: false });
    expect(source.recoverable).toHaveBeenCalledWith(clock(), 25);
    expect(synchronize).toHaveBeenNthCalledWith(2, 'b', { actorId: 'worker', organizationId: 'two' });
  });
  it('bounds a batch and prevents overlapping ticks in one process', async () => {
    let release!: (row: ClaimRow) => void;
    const source = { recoverable: vi.fn().mockResolvedValue(Array.from({ length: 30 }, (_, i) => ({ id: String(i), organizationId: 'org' }))) };
    const synchronize = vi.fn().mockImplementationOnce(() => new Promise(resolve => { release = resolve; })).mockResolvedValue({ state: 'SYNCED' });
    const worker = new YandexClaimRecovery(source, { synchronize }, 'worker');
    const tick = worker.tick();
    await vi.waitFor(() => expect(synchronize).toHaveBeenCalledTimes(1));
    expect((await worker.tick()).skipped).toBe(true);
    release({ state: 'SYNCED' } as ClaimRow);
    expect((await tick).processed).toBe(25);
    expect(synchronize).toHaveBeenCalledTimes(25);
  });
  it('releases the local guard after a database failure and supports a fresh process', async () => {
    const source = { recoverable: vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue([]) };
    const synchronize = vi.fn();
    const worker = new YandexClaimRecovery(source, { synchronize }, 'worker');
    await expect(worker.tick()).rejects.toThrow('down');
    expect((await worker.tick()).skipped).toBe(false);
    expect((await new YandexClaimRecovery(source, { synchronize }, 'worker').tick()).skipped).toBe(false);
  });
});

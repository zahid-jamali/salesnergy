import { describe, expect, it, vi } from 'vitest';
import { createReadinessCheck } from './readiness.js';

describe('readiness', () => {
  it('requires all configured dependencies and recovers from a failure', async () => {
    const database = vi.fn().mockResolvedValue(1);
    const storage = vi.fn().mockRejectedValueOnce(new Error('private details')).mockResolvedValue();
    const check = createReadinessCheck([database, storage], { cacheMs: 0 });

    await expect(check()).resolves.toBe(false);
    await expect(check()).resolves.toBe(true);
    expect(database).toHaveBeenCalledTimes(2);
  });

  it('responds by the deadline and reuses a still-running dependency check', async () => {
    vi.useFakeTimers();
    try {
      let release;
      const slow = vi.fn(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      const check = createReadinessCheck([slow], { timeoutMs: 100, cacheMs: 0 });
      const first = check();
      const concurrent = check();
      await vi.advanceTimersByTimeAsync(100);
      await expect(first).resolves.toBe(false);
      await expect(concurrent).resolves.toBe(false);
      await expect(check()).resolves.toBe(false);
      expect(slow).toHaveBeenCalledOnce();

      release();
      await vi.advanceTimersByTimeAsync(0);
      slow.mockResolvedValue();
      await expect(check()).resolves.toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

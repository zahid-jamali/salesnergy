import { describe, expect, it, vi } from 'vitest';
import { createProcessor } from './processor.js';
import { loadConfig } from './config.js';

describe('createProcessor', () => {
  it('routes a job to the handler with the same name', async () => {
    const handler = vi.fn().mockResolvedValue('done');
    const process = createProcessor({ 'pdf.render': handler });
    const job = { name: 'pdf.render', data: {} };
    await expect(process(job)).resolves.toBe('done');
    expect(handler).toHaveBeenCalledWith(job);
  });

  it('fails for an unknown job name', async () => {
    await expect(createProcessor({})({ name: 'nope' })).rejects.toThrow(/No handler/);
  });

  it('does not treat inherited object keys as handlers', async () => {
    await expect(createProcessor({})({ name: 'toString' })).rejects.toThrow(/No handler/);
  });
});

describe('worker loadConfig', () => {
  it('requires REDIS_URL', () => {
    expect(() => loadConfig({})).toThrow(/REDIS_URL/);
  });

  it('applies defaults', () => {
    expect(loadConfig({ REDIS_URL: 'redis://localhost:6379' }).WORKER_CONCURRENCY).toBe(5);
  });
});

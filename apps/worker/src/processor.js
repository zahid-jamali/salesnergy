// @ts-check

/** Queue that all Phase 1 jobs use until a job needs its own (e.g. PDF rendering). */
export const DEFAULT_QUEUE = 'default';

/**
 * @typedef {(job: import('bullmq').Job) => Promise<unknown>} JobHandler
 */

/**
 * Builds a BullMQ processor that routes each job to its handler by `job.name`.
 * Unknown job names fail loudly instead of being silently dropped.
 * @param {Record<string, JobHandler>} handlers
 * @returns {JobHandler}
 */
export function createProcessor(handlers) {
  return async (job) => {
    const handler = Object.hasOwn(handlers, job.name) ? handlers[job.name] : undefined;
    if (!handler) throw new Error(`No handler for job "${job.name}"`);
    return handler(job);
  };
}

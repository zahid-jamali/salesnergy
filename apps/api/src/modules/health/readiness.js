/**
 * Share one round of checks while a dependency is slow. The response deadline must not
 * release the underlying checks early, or monitoring traffic can exhaust connection pools.
 * @param {Array<() => Promise<unknown>>} checks
 * @param {{ timeoutMs?: number, cacheMs?: number }} [options]
 */
export function createReadinessCheck(checks, { timeoutMs = 1500, cacheMs = 1000 } = {}) {
  /** @type {Promise<boolean> | undefined} */
  let inFlight;
  let cached = false;
  let cacheUntil = 0;

  return async () => {
    if (inFlight) return inFlight;
    if (Date.now() < cacheUntil) return cached;

    /** @type {ReturnType<typeof setTimeout>} */
    let timeout;
    const deadline = new Promise((resolve) => {
      timeout = setTimeout(() => resolve(false), timeoutMs);
    });
    const work = Promise.allSettled(checks.map((check) => Promise.resolve().then(check))).then(
      (results) => results.every(({ status }) => status === 'fulfilled'),
    );
    inFlight = Promise.race([work, deadline]).then((ready) => ready === true);
    const response = inFlight;
    void work.then(async () => {
      clearTimeout(timeout);
      cached = await response;
      cacheUntil = Date.now() + cacheMs;
      inFlight = undefined;
    });
    return response;
  };
}

// @ts-check
// Job handlers by name. Each job lives in its own file under jobs/ (PDF, import, export, email, SMS ...).

/** @type {Record<string, import('../processor.js').JobHandler>} */
export const handlers = {};

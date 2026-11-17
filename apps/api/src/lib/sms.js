// @ts-check
// SMS provider interface and implementations.
// In development, ConsoleSmsProvider logs SMS to logger without calling an external gateway.

/** @typedef {{ to: string, message: string }} SmsMessage */
/** @typedef {{ send(msg: SmsMessage): Promise<void> }} SmsProvider */

/**
 * Creates an SMS provider based on environment config.
 * In development, ConsoleSmsProvider logs messages so OTP codes can be retrieved.
 * @param {import('./config.js').Config} config
 * @param {import('pino').Logger} logger
 * @returns {SmsProvider}
 */
export function createSmsProvider(config, logger) {
  const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(config.WEB_APP_URL);
  return {
    async send(msg) {
      logger.info(
        {
          sms: local ? { to: msg.to, message: msg.message } : { to: msg.to.slice(0, 6) + '...' },
        },
        'sms (console provider, not sent)',
      );
    },
  };
}

/** In-memory SMS provider for tests. */
export function createMemorySmsProvider() {
  /** @type {SmsMessage[]} */
  const sent = [];
  return {
    sent,
    /** @param {SmsMessage} msg */
    async send(msg) {
      sent.push(msg);
    },
  };
}

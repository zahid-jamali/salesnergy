// @ts-check
// Outgoing email behind one small interface, so the provider can change without touching features.
import nodemailer from 'nodemailer';

/** @typedef {{ to: string, subject: string, text: string }} Mail */
/** @typedef {{ send(mail: Mail): Promise<void> }} Mailer */

/**
 * SMTP mailer when SMTP_USER is set; otherwise (development only) a console mailer that logs the email
 * so links can be tested locally. Production config requires SMTP settings.
 * @param {import('./config.js').Config} config
 * @param {import('pino').Logger} logger
 * @returns {Mailer}
 */
export function createMailer(config, logger) {
  if (!config.SMTP_USER) {
    // The body can hold a one-time link. Print it only for a local web app; on any shared server
    // (staging run without SMTP, for example) log the subject only so live links never land in logs.
    const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(config.WEB_APP_URL);
    return {
      async send(mail) {
        logger.info(
          { mail: local ? { subject: mail.subject, text: mail.text } : { subject: mail.subject } },
          'email (console mailer, not sent)',
        );
      },
    };
  }
  const transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    requireTLS: !config.SMTP_SECURE,
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASSWORD },
  });
  return {
    async send(mail) {
      await transport.sendMail({ from: config.MAIL_FROM ?? config.SMTP_USER, ...mail });
    },
  };
}

/** In-memory mailer for tests. */
export function createMemoryMailer() {
  /** @type {Mail[]} */
  const sent = [];
  return {
    sent,
    /** @param {Mail} mail */
    async send(mail) {
      sent.push(mail);
    },
  };
}

// @ts-check

/** Typed application error. The error handler turns it into a safe JSON response. */
export class AppError extends Error {
  /**
   * @param {string} code Stable machine-readable code, e.g. `NOT_FOUND`.
   * @param {number} status HTTP status.
   * @param {string} message Plain-language message safe to show the user.
   * @param {unknown} [details] Optional safe details (e.g. validation issues).
   */
  constructor(code, status, message, details) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

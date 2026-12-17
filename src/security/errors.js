// Errors that are safe to show. Anything else becomes a generic 500 page with
// a request id; database messages, SQL and stack traces never reach clients.

export class AppError extends Error {
  /**
   * @param {number} status
   * @param {string} code machine-readable
   * @param {string} publicMessage shown to the visitor
   * @param {{ retryAfter?: number }} [extra]
   */
  constructor(status, code, publicMessage, extra = {}) {
    super(publicMessage);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.publicMessage = publicMessage;
    this.retryAfter = extra.retryAfter;
  }
}

export const notFound = () => new AppError(404, 'not_found', "We couldn't find that page.");
export const treeNotFound = () =>
  new AppError(404, 'tree_not_found', "We couldn't find that tree. Check the link, or ask its owner to share it again.");
export const forbidden = () => new AppError(403, 'forbidden', 'This request was blocked for your safety. Please reload the page and try again.');
export const tooMany = (/** @type {number} */ retryAfter) =>
  new AppError(429, 'rate_limited', 'Lots of gifts are being wrapped right now. Please wait a little and try again.', { retryAfter });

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

export const serviceUnavailable = () =>
  new AppError(503, 'service_unavailable', 'Our gift workshop is catching its breath. Please try again in a minute. Nothing you sent was lost or stored twice.', { retryAfter: 30 });

const UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH',
  '57014', // statement timeout
  '57P01', '57P02', '57P03', // administrator shutdown, crash shutdown, cannot connect now
  '53300', // too many connections
  '08000', '08001', '08003', '08004', '08006', // connection exceptions
  '40001', '40P01', // serialization failure, deadlock: safe to retry
]);

/**
 * True for database errors that mean "try again shortly" (P4-10). A failed
 * statement is rolled back by PostgreSQL, so nothing was half-stored.
 * @param {any} err
 */
export function isDatabaseUnavailable(err) {
  if (!err) return false;
  if (UNAVAILABLE_CODES.has(err.code)) return true;
  const m = typeof err.message === 'string' ? err.message : '';
  // node-postgres pool and client errors that carry no code
  return /^timeout exceeded when trying to connect$|^Connection terminated|^Client has encountered a connection error/.test(m);
}

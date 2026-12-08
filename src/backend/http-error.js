/**
 * @typedef {{ error: string, status?: number }} ErrorResponse
 * @typedef {object} HttpErrorOptions
 * @property {ErrorResponse & Record<string, unknown>} [body]
 * @property {Record<string, string>} [headers]
 */

// eslint-disable-next-line no-restricted-syntax -- thrown errors need Error's stack trace
export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {HttpErrorOptions} [options]
   */
  constructor(status, message, options = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.body = options.body;
    this.headers = options.headers;
  }
}

/**
 * @param {import('http').ServerResponse} res
 * @param {import('./logger.js').Log} log
 * @param {unknown} err
 */
export function handleRequestError(res, log, err) {
  if (err instanceof HttpError) {
    log.context.error = { message: err.message };
    if (!res.headersSent) {
      res.writeHead(err.status, {
        "content-type": "application/json",
        ...(err.headers ?? {}),
      });
      /** @type {ErrorResponse} */
      const body = err.body ?? { error: err.message, status: err.status };
      res.end(JSON.stringify(body));
    }
    return;
  }

  if (err instanceof Error) {
    log.context.error = { message: err.message };
  }
  if (!res.headersSent) {
    res.writeHead(500, { "content-type": "application/json" });
    /** @type {ErrorResponse} */
    const body = { error: "Internal server error" };
    res.end(JSON.stringify(body));
  }
}

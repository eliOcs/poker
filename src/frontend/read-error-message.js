/**
 * The server's message for a failed request. A proxy in front of the server
 * can answer without a JSON body, as while a deploy restarts it.
 * @param {Response} response
 * @param {string} fallback
 * @returns {Promise<string>}
 */
export async function readErrorMessage(response, fallback) {
  const body =
    /** @type {import('../backend/http-error.js').ErrorResponse | undefined} */ (
      await response.json().catch(() => undefined)
    );
  return body?.error ?? fallback;
}

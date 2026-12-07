import * as z from "zod";
import { getSessionPlayerLogContext } from "./logger.js";
import * as logger from "./logger.js";

/**
 * A field the report can do without: one that is not usable text is dropped
 * rather than losing the whole report.
 * @param {number} maxLength
 */
const optionalText = (maxLength) =>
  z
    .string()
    .trim()
    .transform((text) => text.slice(0, maxLength) || undefined)
    .optional()
    .catch(undefined);

const optionalNumber = z.number().optional().catch(undefined);

export const FrontendErrorReport = z.object(
  {
    level: z.enum(["error", "warn"]).catch("error"),
    type: optionalText(100).transform((type) => type ?? "error"),
    message: z
      .string({ error: "Frontend error message is required" })
      .trim()
      .min(1, "Frontend error message is required")
      .transform((message) => message.slice(0, 500)),
    stack: optionalText(4000),
    filename: optionalText(500),
    source: optionalText(200),
    route: optionalText(500),
    gameId: optionalText(100),
    userAgent: optionalText(500),
    rejection: optionalText(2000),
    line: optionalNumber,
    column: optionalNumber,
    connectionStatus: optionalText(50),
  },
  { error: "Invalid frontend error payload" },
);

/**
 * Logs a frontend error report received from the client
 * @param {import('http').IncomingMessage} req
 * @param {import('./user.js').User} user
 * @param {z.output<typeof FrontendErrorReport>} report
 */
export function logFrontendErrorReport(req, user, report) {
  const { level, ...clientError } = report;
  logger[level]("frontend_error", {
    ...getSessionPlayerLogContext(user),
    request: {
      path: /** @type {string} */ (req.url),
      method: /** @type {string} */ (req.method),
    },
    frontend: clientError,
  });
}

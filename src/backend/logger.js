/**
 * Structured logger for production monitoring
 * Uses native console with configurable format
 */

/**
 * @typedef {import('./user.js').User} UserType
 */

/**
 * Text unless deployment config opts into JSON explicitly.
 * @param {string|undefined} value
 * @returns {"text"|"json"}
 */
function parseLogFormat(value = "text") {
  const format = value.toLowerCase();
  if (format !== "text" && format !== "json") {
    throw new Error(`LOG_FORMAT must be text or json, got ${value}`);
  }
  return format;
}

const format = parseLogFormat(process.env.LOG_FORMAT);

const ANSI = {
  reset: "\u001b[0m",
  dim: "\u001b[2m",
  cyan: "\u001b[36m",
  blue: "\u001b[34m",
  yellow: "\u001b[33m",
  red: "\u001b[31m",
  bold: "\u001b[1m",
};

/**
 * Makes native Error details available to JSON.stringify().
 * @param {string} _key
 * @param {unknown} value
 * @returns {unknown}
 */
function serializeError(_key, value) {
  if (!(value instanceof Error)) {
    return value;
  }

  return {
    ...value,
    name: value.name,
    message: value.message,
    stack: value.stack,
    ...(value.cause !== undefined ? { cause: value.cause } : {}),
    ...(value instanceof AggregateError ? { errors: value.errors } : {}),
  };
}

/**
 * @typedef {object} Log
 * @property {string} level - Log level
 * @property {string} message - Log message
 * @property {number} timestamp - Epoch ms when log was created
 * @property {Record<string, unknown>} context - Accumulated context
 */

/**
 * Creates a log. A plain data object that accumulates context.
 * For one-shot logs, pass directly to info/warn/error/debug.
 * For deferred canonical logs, accumulate context and call emitLog().
 * @param {string} message
 * @returns {Log}
 */
export function createLog(message) {
  return { level: "info", message, timestamp: Date.now(), context: {} };
}

/**
 * Builds session-scoped player context for structured logs.
 * @param {UserType} user
 * @returns {{ session: { playerId: string, playerName?: string, signedIn: boolean } }}
 */
export function getSessionPlayerLogContext(user) {
  return {
    session: {
      playerId: user.id,
      playerName: user.name,
      signedIn: !!user.email,
    },
  };
}

/**
 * Formats a Log as text
 * @param {Log} log
 * @returns {string}
 */
function formatText({ timestamp, level, message, context }) {
  const levelLabel = level.toUpperCase();
  const contextStr = Object.entries(context)
    .map(
      ([k, v]) =>
        `${colorizeContextKey(k)}=${typeof v === "object" && v ? JSON.stringify(v, serializeError) : String(v)}`,
    )
    .join(" ");
  const prefix = `${colorizeTimestamp(timestamp)} ${colorizeLevel(levelLabel, level)}`;
  return `${prefix} ${message}${contextStr ? " " + contextStr : ""}`;
}

/**
 * @param {number} timestamp
 * @returns {string}
 */
function colorizeTimestamp(timestamp) {
  const text = `[${new Date(timestamp).toISOString()}]`;
  return `${ANSI.dim}${text}${ANSI.reset}`;
}

/**
 * @param {string} levelLabel
 * @param {string} level
 * @returns {string}
 */
function colorizeLevel(levelLabel, level) {
  const color =
    level === "error"
      ? ANSI.red
      : level === "warn"
        ? ANSI.yellow
        : level === "debug"
          ? ANSI.blue
          : ANSI.cyan;
  return `${ANSI.bold}${color}${levelLabel}${ANSI.reset}`;
}

/**
 * @param {string} key
 * @returns {string}
 */
function colorizeContextKey(key) {
  return `${ANSI.cyan}${key}${ANSI.reset}`;
}

/**
 * Formats a Log as JSON
 * @param {Log} log
 * @returns {string}
 */
function formatJson({ timestamp, level, message, context }) {
  return JSON.stringify(
    {
      timestamp: new Date(timestamp).toISOString(),
      level,
      message,
      ...context,
    },
    serializeError,
  );
}

/**
 * Core log function — formats a Log and writes it
 * @param {Log} log
 */
function emit(log) {
  const output = format === "json" ? formatJson(log) : formatText(log);

  if (log.level === "error") {
    console.error(output);
  } else if (log.level === "warn") {
    console.warn(output);
  } else {
    console.log(output);
  }
}

/**
 * Log a debug message
 * @param {string} message
 * @param {Record<string, unknown>} [context]
 */
export function debug(message, context = {}) {
  emit({ level: "debug", message, timestamp: Date.now(), context });
}

/**
 * Log an info message
 * @param {string} message
 * @param {Record<string, unknown>} [context]
 */
export function info(message, context = {}) {
  emit({ level: "info", message, timestamp: Date.now(), context });
}

/**
 * Log a warning message
 * @param {string} message
 * @param {Record<string, unknown>} [context]
 */
export function warn(message, context = {}) {
  emit({ level: "warn", message, timestamp: Date.now(), context });
}

/**
 * Log an error message
 * @param {string} message
 * @param {Record<string, unknown>} [context]
 */
export function error(message, context = {}) {
  emit({ level: "error", message, timestamp: Date.now(), context });
}

/**
 * Emits a deferred log as a single structured log line.
 * Adds durationMs computed from the log's timestamp.
 * @param {Log} log
 */
export function emitLog(log) {
  log.context.durationMs = Date.now() - log.timestamp;
  emit(log);
}

// Export for testing
export { format };

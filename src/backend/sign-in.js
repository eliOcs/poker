import crypto from "node:crypto";
import * as z from "zod";

export const EMAIL_SIGN_IN_TTL_MINUTES = Number.parseInt(
  process.env.EMAIL_SIGN_IN_TTL_MINUTES ?? "30",
  10,
);

/** @type {Map<string, { token: string, userId: string, email: string, expiresAt: number, returnPath: string }>} */
const tokensByUserId = new Map();

/** @type {Map<string, { userId: string, email: string, expiresAt: number, returnPath: string }>} */
const tokensByValue = new Map();

export const SignInLinkRequest = z.object({
  // Pragmatic validation for sign-in emails without overfitting to edge cases.
  email: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Valid email is required"),
  // Only a path on this site, so a link cannot send anyone elsewhere.
  returnPath: z
    .string()
    .regex(/^\/(?!\/)/)
    .catch("/"),
});

export const SignInVerifyRequest = z.object({ token: z.string() });

/** @returns {string} */
export function getAppOrigin() {
  const appOrigin = process.env.APP_ORIGIN?.replace(/\/$/, "");
  if (!appOrigin) {
    throw new Error("APP_ORIGIN is required for email sign-in links");
  }
  return appOrigin;
}

export function createEmailSignInToken() {
  return crypto.randomBytes(32).toString("base64url");
}

/**
 * @param {Date} [now]
 * @returns {{ expiresAt: string, expiresInMinutes: number }}
 */
export function getEmailSignInExpiry(now = new Date()) {
  const expiresAt = new Date(
    now.getTime() + EMAIL_SIGN_IN_TTL_MINUTES * 60 * 1000,
  );
  return {
    expiresAt: expiresAt.toISOString(),
    expiresInMinutes: EMAIL_SIGN_IN_TTL_MINUTES,
  };
}

/**
 * @param {string} origin
 * @param {string} token
 * @param {{ path: string, email: string }} [fallback]
 * @returns {string}
 */
export function buildEmailSignInUrl(origin, token, fallback) {
  const url = new URL("/auth/email-sign-in/callback", origin);
  url.searchParams.set("token", token);
  if (fallback) {
    url.searchParams.set("fallback", fallback.path);
    url.searchParams.set("email", fallback.email);
  }
  return url.toString();
}

/**
 * @param {{ token: string, userId: string, email: string, expiresAt: string, returnPath: string }} params
 */
export function saveEmailSignInToken({
  token,
  userId,
  email,
  expiresAt,
  returnPath,
}) {
  const existing = tokensByUserId.get(userId);
  if (existing) {
    tokensByValue.delete(existing.token);
  }

  const entry = {
    token,
    userId,
    email,
    expiresAt: Date.parse(expiresAt),
    returnPath,
  };
  tokensByUserId.set(userId, entry);
  tokensByValue.set(token, {
    userId,
    email,
    expiresAt: entry.expiresAt,
    returnPath,
  });
}

/**
 * @param {{ token: string, userId: string, email: string, expiresAt: string, returnPath: string }} params
 */
export function saveUnrequestedEmailSignInToken({
  token,
  userId,
  email,
  expiresAt,
  returnPath,
}) {
  tokensByValue.set(token, {
    userId,
    email,
    expiresAt: Date.parse(expiresAt),
    returnPath,
  });
}

/**
 * The sign-in a link asks for, while the link is still valid.
 * @param {string} token
 * @returns {{ userId: string, email: string, returnPath: string }|void}
 */
export function findEmailSignInToken(token) {
  const entry = tokensByValue.get(token);
  if (!entry) return;
  if (entry.expiresAt <= Date.now()) {
    forgetEmailSignInToken(token, entry.userId);
    return;
  }
  return {
    userId: entry.userId,
    email: entry.email,
    returnPath: entry.returnPath,
  };
}

/**
 * @param {string} token
 * @returns {{ userId: string, email: string, returnPath: string }|void}
 */
export function consumeEmailSignInToken(token) {
  const signIn = findEmailSignInToken(token);
  if (signIn) forgetEmailSignInToken(token, signIn.userId);
  return signIn;
}

/**
 * @param {string} token
 * @param {string} userId
 */
function forgetEmailSignInToken(token, userId) {
  tokensByValue.delete(token);
  if (tokensByUserId.get(userId)?.token === token) {
    tokensByUserId.delete(userId);
  }
}

export function clearEmailSignInTokens() {
  tokensByUserId.clear();
  tokensByValue.clear();
}

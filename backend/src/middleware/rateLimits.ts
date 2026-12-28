import rateLimit, { ipKeyGenerator } from "express-rate-limit";

const isProd = process.env.NODE_ENV === "production";

/** Brute-force protection for login: keyed by IP + email. */
export const loginLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: isProd ? 10 : 100,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) =>
    `${ipKeyGenerator(req.ip ?? "")}:${String(req.body?.email ?? "").trim().toLowerCase()}`,
  message: { message: "Too many sign-in attempts. Please wait 15 minutes and try again." },
});

/** Password reset requests. */
export const passwordResetLimiter = rateLimit({
  windowMs: 60 * 60_000,
  max: isProd ? 5 : 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many password reset requests. Please try again later." },
});

/** Inbound webhooks (Meta / LeadSync). Generous, but caps abuse. */
export const webhookLimiter = rateLimit({
  windowMs: 60_000,
  max: isProd ? 600 : 5000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many webhook requests" },
});

/** WhatsApp send endpoints, per user. */
export const whatsappSendLimiter = rateLimit({
  windowMs: 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String((req as any).user?.id ?? ipKeyGenerator(req.ip ?? "")),
  message: { message: "You are sending WhatsApp messages too quickly. Please slow down." },
});

/**
 * Phone registration for push. A phone needs this about once per app start; older app
 * versions sent it many times a second. It has its own budget so those repeats can
 * never use up the shared limit and slow down sign-in or other screens.
 */
export const pushTokenLimiter = rateLimit({
  windowMs: 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  // Per phone, not per network: phones sharing one Wi-Fi must not share this budget.
  keyGenerator: (req) => `${ipKeyGenerator(req.ip ?? "")}:${String(req.body?.token ?? "").slice(-64)}`,
  message: { code: "RATE_LIMITED", message: "This phone is already registered." },
});

/** Token refresh: generous for real devices, blocks brute force on refresh tokens. */
export const refreshLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: isProd ? 120 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { code: "RATE_LIMITED", message: "Too many requests. Please try again shortly." },
});

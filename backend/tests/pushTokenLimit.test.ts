import express from "express";
import rateLimit from "express-rate-limit";
import { expect, it } from "vitest";
import { pushTokenLimiter } from "../src/middleware/rateLimits";

it("push registration repeats cannot use up the shared request limit", async () => {
  const app = express();
  app.use(express.json());
  app.use(rateLimit({ windowMs: 60_000, max: 15, skip: (req) => req.path.endsWith("/notifications/push-token") }));
  app.post("/api/notifications/push-token", pushTokenLimiter, (_req, res) => res.status(401).end());
  app.post("/api/auth/login", (_req, res) => res.json({ ok: true }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const codes: number[] = [];
    for (let i = 0; i < 40; i++) codes.push((await fetch(`${base}/api/notifications/push-token`, { method: "POST" })).status);
    expect(codes.filter((c) => c === 401)).toHaveLength(10);
    expect(codes.filter((c) => c === 429)).toHaveLength(30);
    expect((await fetch(`${base}/api/auth/login`, { method: "POST" })).status).toBe(200);

    // A second phone on the same Wi-Fi still registers.
    const other = await fetch(`${base}/api/notifications/push-token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "ExponentPushToken[second-phone]" }),
    });
    expect(other.status).toBe(401);
  } finally {
    server.close();
  }
});

import { Router } from "express";
import { timingSafeEqual } from "crypto";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { releaseHeldLeads, assignUnassignedLeads } from "../services/leadDelivery.service";
import { processFollowupReminders } from "../services/followupReminder.service";
import { processAutoReassign, processDailyDigests } from "../services/automation.service";
import { retryFailedWebhookEvents } from "../services/webhookEvents.service";

const r = Router();

function secretMatches(supplied: string) {
  const secret = env.CRON_SECRET || "";
  if (!secret || !supplied) return false;
  const a = Buffer.from(secret);
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * GET|POST /api/cron/tick
 *
 * Runs one pass of the background jobs that a long-running server does on timers.
 * Serverless hosts (Vercel) have no timers, so call this every minute from a scheduler:
 *   - Vercel Cron (sends "Authorization: Bearer <CRON_SECRET>" automatically), or
 *   - any external cron service with header "x-cron-secret: <CRON_SECRET>".
 * Every job is idempotent (atomic claims in MongoDB), so overlapping calls are safe.
 */
async function tick(req: any, res: any) {
  if (!env.CRON_SECRET) return res.status(503).json({ message: "CRON_SECRET is not configured" });
  const bearer = String(req.header("authorization") || "").replace(/^Bearer\s+/i, "");
  const supplied = bearer || String(req.header("x-cron-secret") || "");
  if (!secretMatches(supplied)) return res.status(401).json({ message: "Invalid cron secret" });

  const io = req.app.get("io");
  const jobs: [string, () => Promise<unknown>][] = [
    ["release-held-leads", () => releaseHeldLeads(io)],
    ["assign-unassigned-leads", () => assignUnassignedLeads(io)],
    ["followup-reminders", () => processFollowupReminders(io)],
    ["auto-reassign", () => processAutoReassign(io)],
    ["daily-digests", () => processDailyDigests()],
    ["webhook-retry", () => retryFailedWebhookEvents(io)],
  ];

  const results: Record<string, { ok: boolean; ms: number; error?: string }> = {};
  for (const [name, run] of jobs) {
    const started = Date.now();
    try {
      await run();
      results[name] = { ok: true, ms: Date.now() - started };
    } catch (error: any) {
      results[name] = { ok: false, ms: Date.now() - started, error: error?.message };
      logger.error(`[cron] job failed: ${name}`, { error: error?.message });
    }
  }
  res.json({ ok: Object.values(results).every((x) => x.ok), results });
}

r.get("/tick", tick);
r.post("/tick", tick);

export default r;

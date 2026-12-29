import { WhatsAppMessage, AUTO_MESSAGE_KINDS } from "../../models/WhatsApp";
import { Lead } from "../../models/Lead";
import { whatsappManager } from "./sessionManager";
import { createDocumentDownloadUrl } from "../s3.service";
import { logActivity } from "../../utils/activity";
import { emitLeadEvent } from "../../sockets";
import { logger } from "../../config/logger";
import { withFooter } from "./template";
import { dailyLimitFor } from "./limits";
import { env } from "../../config/env";

/**
 * Two independent lanes share each business's WhatsApp number:
 *  - "auto":   instant welcome + quick replies (short gap, checked every second)
 *  - "manual": messages sent by people, incl. bulk sends (human-like 4–9s gap)
 * A burst of manual sends therefore never delays a lead's instant reply.
 */
export type QueueLane = "auto" | "manual";
const lanes: Record<QueueLane, { running: boolean; nextAllowedAt: Map<string, number> }> = {
  auto: { running: false, nextAllowedAt: new Map() },
  manual: { running: false, nextAllowedAt: new Map() },
};
/** Never put two messages on one number closer together than this, across lanes. */
const lastSentAt = new Map<string, number>();
const MIN_SPACING_MS = 1_000;

/** Last time the auto lane checked for messages waiting on a disconnected business. */
let lastWakeCheck = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const randomGap = () => env.WA_MIN_GAP_MS + Math.floor(Math.random() * Math.max(0, env.WA_MAX_GAP_MS - env.WA_MIN_GAP_MS));
const autoGap = () => 1_200 + Math.floor(Math.random() * 1_300);

function startOfTodayIST() {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  return new Date(`${today}T00:00:00+05:30`);
}

/** Messages already sent (or in flight) today for a business — used for the daily safety cap. */
export async function sentTodayCount(businessId: string) {
  return WhatsAppMessage.countDocuments({
    business: businessId,
    status: { $in: ["SENDING", "SENT", "DELIVERED", "READ"] },
    createdAt: { $gte: startOfTodayIST() },
  });
}

async function emitUpdate(io: any, msg: any) {
  const lead: any = await Lead.findById(msg.lead).select("assignedTo business").lean();
  emitLeadEvent(
    io,
    "whatsapp_message",
    { messageId: String(msg._id), leadId: String(msg.lead), status: msg.status, error: msg.error },
    { assignedTo: lead?.assignedTo, business: lead?.business || msg.business },
  );
}

async function deliver(io: any, msg: any) {
  const businessId = String(msg.business);
  const jid = await whatsappManager.resolveJid(businessId, msg.to);
  if (!jid) {
    msg.status = "FAILED";
    msg.error = "This number is not on WhatsApp";
    await msg.save();
    return;
  }

  const ids: string[] = [];
  // Every message carries the fixed TBS footer (added here, so no template can remove it).
  // A documents-only message still gets the footer as its text.
  const text = withFooter(msg.body);
  {
    const id = await whatsappManager.sendText(businessId, jid, text);
    if (id) ids.push(id);
  }

  for (const doc of msg.documents || []) {
    await sleep(1200 + Math.floor(Math.random() * 1800));
    const url = doc.storageKey ? await createDocumentDownloadUrl(doc.storageKey) : doc.url;
    if (!url) continue;
    const id = await whatsappManager.sendDocument(businessId, jid, {
      url,
      fileName: doc.name || "document.pdf",
      mimetype: doc.mimeType || "application/pdf",
    });
    if (id) ids.push(id);
  }

  msg.status = "SENT";
  msg.jid = jid;
  msg.waMessageIds = ids;
  msg.sentAt = new Date();
  msg.error = undefined;
  await msg.save();

  const automatic = AUTO_MESSAGE_KINDS.includes(msg.kind);
  // An automatic message is not a human contact: it must not satisfy the first-call SLA.
  await Lead.updateOne(
    { _id: msg.lead },
    { $set: automatic ? { lastWhatsAppAt: new Date() } : { lastWhatsAppAt: new Date(), lastContactAt: new Date() } },
  );
  await logActivity({
    lead: String(msg.lead),
    actor: msg.sentBy ? String(msg.sentBy) : undefined,
    type: "WHATSAPP_SENT",
    title: msg.kind === "AUTO_WELCOME" ? "WhatsApp welcome sent automatically" : msg.kind === "QUICK_REPLY" ? `WhatsApp quick reply ${msg.quickReplyKey || ""} sent`.trim() : "WhatsApp sent",
    description: `${msg.body ? msg.body.slice(0, 120) : "Documents"}${msg.documents?.length ? ` · ${msg.documents.length} document(s)` : ""}`,
  });
}

/**
 * Sends at most one queued message per connected business per tick, with a
 * randomized human-like gap between messages and a per-number daily cap.
 */
export async function processWhatsAppQueue(io: any, lane: QueueLane = "manual") {
  const state = lanes[lane];
  if (state.running || !env.WA_ENABLED) return;
  state.running = true;
  const kindFilter = lane === "auto" ? { kind: { $in: AUTO_MESSAGE_KINDS } } : { kind: { $nin: AUTO_MESSAGE_KINDS } };
  try {
    // Expire messages that waited too long (e.g. WhatsApp never reconnected). An instant
    // welcome that is hours late is no longer instant, so it expires sooner.
    const maxAge = lane === "auto" ? 6 * 60 * 60_000 : 24 * 60 * 60_000;
    const expired = await WhatsAppMessage.updateMany(
      { ...kindFilter, status: "QUEUED", createdAt: { $lt: new Date(Date.now() - maxAge) } },
      { $set: { status: "FAILED", error: `Expired: WhatsApp was not connected within ${lane === "auto" ? 6 : 24} hours` } },
    );
    if (expired.modifiedCount) logger.warn("[whatsapp] expired queued messages", { lane, count: expired.modifiedCount });

    // Messages waiting for a business that isn't connected here: reconnect it now (every 5s
    // at most) instead of waiting for the restore check, so instant replies go out quickly.
    if (lane === "auto" && Date.now() - lastWakeCheck > 5_000) {
      lastWakeCheck = Date.now();
      const waiting = await WhatsAppMessage.distinct("business", { status: "QUEUED" });
      for (const id of waiting) {
        if (!whatsappManager.isConnected(String(id))) void whatsappManager.ensureConnected(String(id)).catch(() => {});
      }
    }

    for (const businessId of whatsappManager.connectedBusinessIds()) {
      const now = Date.now();
      if ((state.nextAllowedAt.get(businessId) || 0) > now) continue;
      if (now - (lastSentAt.get(businessId) || 0) < MIN_SPACING_MS) continue;
      if ((await sentTodayCount(businessId)) >= (await dailyLimitFor(businessId))) continue;

      const msg = await WhatsAppMessage.findOneAndUpdate(
        {
          ...kindFilter,
          business: businessId,
          status: "QUEUED",
          $or: [{ nextAttemptAt: { $exists: false } }, { nextAttemptAt: { $lte: new Date() } }],
        },
        { $set: { status: "SENDING" }, $inc: { attempts: 1 } },
        { sort: { createdAt: 1 }, new: true },
      );
      if (!msg) continue;

      state.nextAllowedAt.set(businessId, Date.now() + (lane === "auto" ? autoGap() : randomGap()));
      lastSentAt.set(businessId, Date.now());
      await emitUpdate(io, msg);

      try {
        await deliver(io, msg);
      } catch (error: any) {
        const message = String(error?.message || error).slice(0, 300);
        if (msg.attempts < 3 && whatsappManager.isConnected(businessId)) {
          msg.status = "QUEUED";
          msg.nextAttemptAt = new Date(Date.now() + 30_000 * msg.attempts);
          msg.error = `Retrying: ${message}`;
        } else {
          msg.status = whatsappManager.isConnected(businessId) ? "FAILED" : "QUEUED";
          msg.error = message;
        }
        await msg.save();
        logger.warn("[whatsapp] send failed", { lane, businessId, messageId: msg.id, error: message });
      }
      await emitUpdate(io, msg);
    }
  } catch (error: any) {
    logger.error("[whatsapp] queue tick failed", { lane, error: error?.message });
  } finally {
    state.running = false;
  }
}

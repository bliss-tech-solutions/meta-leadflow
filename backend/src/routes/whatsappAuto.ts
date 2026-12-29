import { Router, Request } from "express";
import { auth, roles } from "../middleware/auth";
import { validateBody, objectId, z } from "../middleware/validate";
import { WhatsAppAutoReply, WhatsAppMessage, AUTO_MESSAGE_KINDS } from "../models/WhatsApp";
import { Business } from "../models/Business";
import { BusinessProject } from "../models/BusinessProject";
import { whatsappManager } from "../services/whatsapp/sessionManager";
import { TEMPLATE_VARIABLES, WHATSAPP_FOOTER } from "../services/whatsapp/template";
import { DEFAULT_WELCOME_BODY, getAutoReplyConfig, renderWelcome } from "../services/whatsapp/autoReply";
import { dailyLimitFor } from "../services/whatsapp/limits";
import { sentTodayCount } from "../services/whatsapp/queue";
import { env } from "../config/env";

/**
 * Instant WhatsApp thank-you to every new lead, kept on its own API (and its own queue
 * lane) so it is independent of the manual WhatsApp send flow. It is always on for every
 * business; only an admin can change the wording.
 *
 *   GET  /api/whatsapp-auto/settings   wording, preview, status, stats
 *   PUT  /api/whatsapp-auto/settings   admins: the wording
 *   POST /api/whatsapp-auto/reset      admins: restore the default wording
 *   GET  /api/whatsapp-auto/activity   recent automatic messages
 */
const r = Router();

async function businessFor(req: Request): Promise<string | null> {
  const u = req.user!;
  if (u.role === "ADMIN" || u.role === "MANAGER") {
    const q = String(req.query.business || "");
    return objectId.safeParse(q).success ? q : null;
  }
  if (u.role === "BUSINESS" && u.business) return String(u.business);
  return null;
}

const isAdmin = (req: Request) => req.user!.role === "ADMIN" || req.user!.role === "MANAGER";

r.get("/settings", auth, roles("ADMIN", "MANAGER", "BUSINESS"), async (req, res) => {
  const businessId = await businessFor(req);
  if (!businessId) return res.status(400).json({ message: "Choose a business" });

  const since = new Date(Date.now() - 7 * 24 * 60 * 60_000);
  const [config, stored, business, project, welcomes, queued, failed, sentToday, dailyLimit] = await Promise.all([
    getAutoReplyConfig(businessId),
    WhatsAppAutoReply.exists({ business: businessId }),
    Business.findById(businessId).select("name contactNo").lean(),
    BusinessProject.findOne({ business: businessId }).sort({ createdAt: -1 }).select("name location reraNumber stage products").lean(),
    WhatsAppMessage.countDocuments({ business: businessId, kind: "AUTO_WELCOME", status: { $in: ["SENT", "DELIVERED", "READ"] }, createdAt: { $gte: since } }),
    WhatsAppMessage.countDocuments({ business: businessId, kind: { $in: AUTO_MESSAGE_KINDS }, status: { $in: ["QUEUED", "SENDING"] } }),
    WhatsAppMessage.countDocuments({ business: businessId, kind: { $in: AUTO_MESSAGE_KINDS }, status: "FAILED", createdAt: { $gte: since } }),
    sentTodayCount(businessId),
    dailyLimitFor(businessId),
  ]);

  // Preview with a sample lead and the business's latest project.
  const ctx = { lead: { name: "Rahul Sharma", phone: "+919800000000" }, project: project as any, business: business as any, sender: { name: "Your sales team" } };

  res.json({
    welcomeBody: config.welcomeBody,
    usesDefaults: !stored,
    canEdit: isAdmin(req),
    whatsappEnabledOnServer: env.WA_ENABLED,
    connected: whatsappManager.isConnected(businessId),
    variables: TEMPLATE_VARIABLES,
    footer: WHATSAPP_FOOTER,
    defaults: { welcomeBody: DEFAULT_WELCOME_BODY },
    preview: { welcome: renderWelcome(config, ctx), footer: WHATSAPP_FOOTER, projectName: (project as any)?.name || null, sampleLead: ctx.lead.name },
    stats: { sent7d: welcomes, queued, failed7d: failed, sentToday, dailyLimit },
  });
});

const settingsSchema = z.object({ welcomeBody: z.string().trim().min(1, "Write a message").max(3000) });

r.put("/settings", auth, roles("ADMIN", "MANAGER"), validateBody(settingsSchema), async (req, res) => {
  const businessId = await businessFor(req);
  if (!businessId) return res.status(400).json({ message: "Choose a business" });
  await WhatsAppAutoReply.updateOne(
    { business: businessId },
    { $set: { welcomeBody: req.body.welcomeBody, updatedBy: req.user!.id }, $setOnInsert: { business: businessId } },
    { upsert: true, runValidators: true },
  );
  res.json({ welcomeBody: (await getAutoReplyConfig(businessId)).welcomeBody });
});

r.post("/reset", auth, roles("ADMIN", "MANAGER"), async (req, res) => {
  const businessId = await businessFor(req);
  if (!businessId) return res.status(400).json({ message: "Choose a business" });
  await WhatsAppAutoReply.updateOne(
    { business: businessId },
    { $unset: { welcomeBody: 1 }, $set: { updatedBy: req.user!.id } },
  );
  res.json({ welcomeBody: (await getAutoReplyConfig(businessId)).welcomeBody });
});

r.get("/activity", auth, roles("ADMIN", "MANAGER", "BUSINESS"), async (req, res) => {
  const businessId = await businessFor(req);
  if (!businessId) return res.status(400).json({ message: "Choose a business" });
  const messages = await WhatsAppMessage.find({ business: businessId, kind: { $in: AUTO_MESSAGE_KINDS } })
    .sort({ createdAt: -1 })
    .limit(20)
    .select("lead kind quickReplyKey status error createdAt sentAt")
    .populate("lead", "name phone")
    .lean();
  res.json({ messages });
});

export default r;

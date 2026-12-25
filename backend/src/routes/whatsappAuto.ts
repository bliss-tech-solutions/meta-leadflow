import { Router, Request } from "express";
import { auth, roles } from "../middleware/auth";
import { validateBody, objectId, z } from "../middleware/validate";
import { WhatsAppAutoReply, WhatsAppMessage, AUTO_MESSAGE_KINDS } from "../models/WhatsApp";
import { Business } from "../models/Business";
import { BusinessProject } from "../models/BusinessProject";
import { whatsappManager } from "../services/whatsapp/sessionManager";
import { TEMPLATE_VARIABLES, WHATSAPP_FOOTER, renderTemplate, withFooter } from "../services/whatsapp/template";
import {
  DEFAULT_QUICK_REPLIES,
  DEFAULT_WELCOME_BODY,
  getAutoReplyConfig,
  quickReplyMenu,
  renderWelcome,
} from "../services/whatsapp/autoReply";
import { env } from "../config/env";

/**
 * Instant WhatsApp welcome + quick replies, kept on its own API (and its own queue
 * lane) so it is independent of the manual WhatsApp send flow.
 *
 *   GET  /api/whatsapp-auto/settings   config, preview, stats
 *   PUT  /api/whatsapp-auto/settings   admins: everything · business owner: on/off only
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
  const [config, stored, business, project, welcomes, quickReplies, queued, failed] = await Promise.all([
    getAutoReplyConfig(businessId),
    WhatsAppAutoReply.exists({ business: businessId }),
    Business.findById(businessId).select("name contactNo").lean(),
    BusinessProject.findOne({ business: businessId }).sort({ createdAt: -1 }).select("name location reraNumber stage products").lean(),
    WhatsAppMessage.countDocuments({ business: businessId, kind: "AUTO_WELCOME", status: { $in: ["SENT", "DELIVERED", "READ"] }, createdAt: { $gte: since } }),
    WhatsAppMessage.countDocuments({ business: businessId, kind: "QUICK_REPLY", status: { $in: ["SENT", "DELIVERED", "READ"] }, createdAt: { $gte: since } }),
    WhatsAppMessage.countDocuments({ business: businessId, kind: { $in: AUTO_MESSAGE_KINDS }, status: { $in: ["QUEUED", "SENDING"] } }),
    WhatsAppMessage.countDocuments({ business: businessId, kind: { $in: AUTO_MESSAGE_KINDS }, status: "FAILED", createdAt: { $gte: since } }),
  ]);

  // Preview with a sample lead and the business's latest project.
  const ctx = { lead: { name: "Rahul Sharma", phone: "+919800000000" }, project: project as any, business: business as any, sender: { name: "Your sales team" } };

  res.json({
    config,
    usesDefaults: !stored,
    canEdit: isAdmin(req),
    whatsappEnabledOnServer: env.WA_ENABLED,
    connected: whatsappManager.isConnected(businessId),
    variables: TEMPLATE_VARIABLES,
    footer: WHATSAPP_FOOTER,
    defaults: { welcomeBody: DEFAULT_WELCOME_BODY, quickReplies: DEFAULT_QUICK_REPLIES },
    preview: {
      welcome: withFooter(renderWelcome(config, ctx)),
      menu: config.quickRepliesEnabled ? quickReplyMenu(config.quickReplies) : "",
      replies: config.quickReplies.map((o) => ({ key: o.key, label: o.label, text: withFooter(renderTemplate(o.reply, ctx)), sendBrochure: o.sendBrochure, notifySales: o.notifySales })),
      projectName: (project as any)?.name || null,
    },
    stats: { welcomesSent7d: welcomes, quickRepliesSent7d: quickReplies, queued, failed7d: failed },
  });
});

const optionSchema = z.object({
  key: z.string().regex(/^[1-9]$/, "Option keys are single digits 1–9"),
  label: z.string().trim().min(1).max(60),
  reply: z.string().trim().max(2000).default(""),
  sendBrochure: z.boolean().default(false),
  notifySales: z.boolean().default(false),
});

const settingsSchema = z.object({
  enabled: z.boolean().optional(),
  welcomeBody: z.string().trim().max(3000).optional(),
  attachBrochure: z.boolean().optional(),
  quickRepliesEnabled: z.boolean().optional(),
  quickReplies: z
    .array(optionSchema)
    .max(6)
    .refine((list) => new Set(list.map((o) => o.key)).size === list.length, "Each option needs a different number")
    .refine((list) => list.every((o) => o.reply || o.sendBrochure || o.notifySales), "Every option needs a reply, a brochure or a team alert")
    .optional(),
  replyWindowHours: z.number().int().min(1).max(720).optional(),
});

r.put("/settings", auth, roles("ADMIN", "MANAGER", "BUSINESS"), validateBody(settingsSchema), async (req, res) => {
  const businessId = await businessFor(req);
  if (!businessId) return res.status(400).json({ message: "Choose a business" });
  const body = req.body as z.infer<typeof settingsSchema>;

  // Wording is admin-approved (same rule as templates); the owner can only switch it on/off.
  const update: Record<string, unknown> = isAdmin(req) ? { ...body } : { enabled: body.enabled };
  if (!isAdmin(req) && Object.keys(body).some((k) => k !== "enabled")) {
    return res.status(403).json({ message: "Only an admin can change the message wording. You can turn it on or off." });
  }
  for (const k of Object.keys(update)) if (update[k] === undefined) delete update[k];
  if (!Object.keys(update).length) return res.status(400).json({ message: "Nothing to update" });

  await WhatsAppAutoReply.updateOne(
    { business: businessId },
    { $set: { ...update, updatedBy: req.user!.id }, $setOnInsert: { business: businessId } },
    { upsert: true, runValidators: true },
  );
  res.json({ config: await getAutoReplyConfig(businessId) });
});

r.post("/reset", auth, roles("ADMIN", "MANAGER"), async (req, res) => {
  const businessId = await businessFor(req);
  if (!businessId) return res.status(400).json({ message: "Choose a business" });
  await WhatsAppAutoReply.updateOne(
    { business: businessId },
    { $unset: { welcomeBody: 1, quickReplies: 1 }, $set: { updatedBy: req.user!.id } },
  );
  res.json({ config: await getAutoReplyConfig(businessId) });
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

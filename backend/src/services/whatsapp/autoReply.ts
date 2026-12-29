import { WhatsAppAutoReply, WhatsAppMessage, type IQuickReplyOption } from "../../models/WhatsApp";
import { Lead } from "../../models/Lead";
import { Business } from "../../models/Business";
import { User } from "../../models/User";
import { Notification } from "../../models/Notification";
import { renderTemplate, type TemplateContext } from "./template";
import { normalizePhone } from "../../utils/phone";
import { logActivity } from "../../utils/activity";
import { logger } from "../../config/logger";
import { env } from "../../config/env";

/* ------------------------------------------------------------------ */
/* Defaults                                                            */
/* ------------------------------------------------------------------ */

/** A short, warm acknowledgement. Nothing else: no menu, no attachments. */
export const DEFAULT_WELCOME_BODY = `Hi {{first_name}} 👋

Thank you for your interest in *{{project}}*. We've received your enquiry, and our team will get in touch with you shortly.

Stay connected with us!
*{{business}}*`;

export const DEFAULT_QUICK_REPLIES: IQuickReplyOption[] = [
  {
    key: "1",
    label: "Brochure & price list",
    reply: "Here are the details for *{{project}}* 📄\n\n{{price}}\n\nRERA: {{rera}}",
    sendBrochure: true,
    notifySales: false,
  },
  {
    key: "2",
    label: "Book a site visit",
    reply: "Wonderful, {{first_name}}! 🏡 Our team will call you shortly to fix a convenient time to visit *{{project}}*.\n\n📍 {{location}}",
    sendBrochure: false,
    notifySales: true,
  },
  {
    key: "3",
    label: "Talk to our sales team",
    reply: "Thanks {{first_name}}! {{sales_name}} from {{business}} will call you shortly. 📞 {{business_phone}}",
    sendBrochure: false,
    notifySales: true,
  },
  {
    key: "4",
    label: "Location",
    reply: "📍 *{{project}}* is located at {{location}}.\n\nReply 2 to book a site visit.",
    sendBrochure: false,
    notifySales: false,
  },
];

const KEY_EMOJI: Record<string, string> = { "1": "1️⃣", "2": "2️⃣", "3": "3️⃣", "4": "4️⃣", "5": "5️⃣", "6": "6️⃣", "7": "7️⃣", "8": "8️⃣", "9": "9️⃣" };
/** Stop answering a lead automatically after this many quick replies (loop guard). */
const MAX_QUICK_REPLIES_PER_LEAD = 10;

export type AutoReplyConfig = {
  enabled: boolean;
  welcomeBody: string;
  attachBrochure: boolean;
  quickRepliesEnabled: boolean;
  quickReplies: IQuickReplyOption[];
  replyWindowHours: number;
};

/**
 * Effective config for a business. The instant reply is always on for every business and
 * is a single thank-you message: no quick-reply menu and no brochure. Only the wording
 * can be changed (by an admin); stored on/off, menu and brochure settings are ignored.
 */
export async function getAutoReplyConfig(businessId: string): Promise<AutoReplyConfig> {
  const doc: any = await WhatsAppAutoReply.findOne({ business: businessId }).select("welcomeBody").lean();
  return {
    enabled: true,
    welcomeBody: doc?.welcomeBody?.trim() ? doc.welcomeBody : DEFAULT_WELCOME_BODY,
    attachBrochure: false,
    quickRepliesEnabled: false,
    quickReplies: [],
    replyWindowHours: 72,
  };
}

/** The numbered menu appended to the welcome message. */
export function quickReplyMenu(options: IQuickReplyOption[]) {
  if (!options.length) return "";
  return ["Reply with a number:", ...options.map((o) => `${KEY_EMOJI[o.key] || `${o.key}.`} ${o.label}`)].join("\n");
}

/** Render the welcome text (+ quick-reply menu) for a context. */
export function renderWelcome(config: AutoReplyConfig, ctx: TemplateContext) {
  const body = renderTemplate(config.welcomeBody, ctx);
  const menu = config.quickRepliesEnabled ? quickReplyMenu(config.quickReplies) : "";
  return [body, menu].filter(Boolean).join("\n\n").trim();
}

/* ------------------------------------------------------------------ */
/* Lead context                                                        */
/* ------------------------------------------------------------------ */

async function loadLeadContext(leadId: string) {
  const lead: any = await Lead.findById(leadId)
    .select("name phone email business businessProject assignedTo whatsappOptOut source")
    .populate("businessProject", "name location reraNumber stage products documents business")
    .populate("assignedTo", "name")
    .lean();
  if (!lead) return null;
  const businessId = String(lead.business || lead.businessProject?.business || "");
  if (!businessId) return null;
  const business: any = await Business.findById(businessId).select("name contactNo isActive").lean();
  const ctx: TemplateContext = {
    lead,
    project: lead.businessProject || null,
    business,
    sender: { name: lead.assignedTo?.name || business?.name || "" },
  };
  return { lead, businessId, business, ctx };
}

function brochureDocs(project: any) {
  return (project?.documents || [])
    .filter((d: any) => String(d.category || "BROCHURE").toUpperCase() === "BROCHURE" && (d.storageKey || d.url) && !d.isDemo)
    .slice(0, 2)
    .map((d: any) => ({ documentId: d._id, name: d.name, storageKey: d.storageKey, url: d.storageKey ? undefined : d.url, mimeType: d.mimeType || "application/pdf" }));
}

/* ------------------------------------------------------------------ */
/* Instant welcome on a new lead                                       */
/* ------------------------------------------------------------------ */

/**
 * Queue the instant "thank you for your interest" message for a newly received lead.
 * Never throws: a WhatsApp problem must not affect lead intake.
 */
export async function queueWelcomeForLead(leadId: string): Promise<"queued" | "skipped"> {
  try {
    if (!env.WA_ENABLED) return "skipped";
    const loaded = await loadLeadContext(leadId);
    if (!loaded) return "skipped";
    const { lead, businessId, business, ctx } = loaded;
    if (lead.whatsappOptOut || business?.isActive === false) return "skipped";

    const config = await getAutoReplyConfig(businessId);
    if (!config.enabled) return "skipped";

    const to = normalizePhone(lead.phone, env.WA_DEFAULT_COUNTRY_CODE);
    if (!to) return "skipped";
    if (await WhatsAppMessage.exists({ lead: lead._id, kind: "AUTO_WELCOME" })) return "skipped";

    await WhatsAppMessage.create({
      business: businessId,
      lead: lead._id,
      kind: "AUTO_WELCOME",
      to,
      body: renderWelcome(config, ctx),
      documents: config.attachBrochure ? brochureDocs(ctx.project) : [],
      status: "QUEUED",
    });
    return "queued";
  } catch (error: any) {
    // Duplicate key = the welcome was already queued by a concurrent webhook delivery.
    if (error?.code !== 11000) logger.warn("[whatsapp] could not queue welcome", { leadId, error: error?.message });
    return "skipped";
  }
}

/* ------------------------------------------------------------------ */
/* Incoming replies → quick replies                                    */
/* ------------------------------------------------------------------ */

function textOf(message: any): string {
  const m = message?.message || {};
  const inner = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m;
  return String(
    inner.conversation ||
      inner.extendedTextMessage?.text ||
      inner.buttonsResponseMessage?.selectedButtonId ||
      inner.listResponseMessage?.singleSelectReply?.selectedRowId ||
      inner.templateButtonReplyMessage?.selectedId ||
      "",
  ).trim();
}

/** Match "1", "1️⃣", "1.", "option 1" or the option label. */
export function matchQuickReply(text: string, options: IQuickReplyOption[]): IQuickReplyOption | null {
  const t = text.toLowerCase().replace(/\uFE0F|\u20E3/g, "").trim();
  if (!t || t.length > 60) return null;
  const digit = t.match(/^(?:option\s*)?(\d)\s*[.)]?$/);
  if (digit) return options.find((o) => o.key === digit[1]) || null;
  return options.find((o) => o.label.toLowerCase() === t) || null;
}

/**
 * Called for every incoming WhatsApp message on a business's linked number.
 * If it is a lead answering the welcome menu, queue the matching quick reply.
 */
export async function handleIncomingMessage(businessId: string, message: any) {
  try {
    const key = message?.key || {};
    if (key.fromMe) return;
    const remote = String(key.remoteJid || "");
    if (!remote || remote.endsWith("@g.us") || remote.endsWith("@broadcast") || remote.endsWith("@newsletter")) return;

    const text = textOf(message);
    if (!text) return;

    // WhatsApp may address the chat by phone JID or by a privacy "LID"; try both.
    const jids = [remote, key.remoteJidAlt, key.senderPn, key.participant].filter(Boolean).map(String);
    const phones = jids.filter((j) => j.endsWith("@s.whatsapp.net")).map((j) => j.split("@")[0].split(":")[0]);

    const config = await getAutoReplyConfig(businessId);
    const since = new Date(Date.now() - config.replyWindowHours * 60 * 60_000);
    const welcome: any = await WhatsAppMessage.findOne({
      business: businessId,
      kind: "AUTO_WELCOME",
      status: { $in: ["SENT", "DELIVERED", "READ"] },
      sentAt: { $gte: since },
      $or: [{ jid: { $in: jids } }, ...(phones.length ? [{ to: { $in: phones } }] : [])],
    })
      .sort({ sentAt: -1 })
      .lean();
    if (!welcome) return;

    await logActivity({
      lead: String(welcome.lead),
      type: "WHATSAPP_REPLY",
      title: "Lead replied on WhatsApp",
      description: text.slice(0, 300),
    }).catch(() => undefined);
    await Lead.updateOne({ _id: welcome.lead }, { $set: { lastWhatsAppReplyAt: new Date() } }).catch(() => undefined);

    if (!config.enabled || !config.quickRepliesEnabled) return;
    const option = matchQuickReply(text, config.quickReplies);
    if (!option) return;

    const sentCount = await WhatsAppMessage.countDocuments({ lead: welcome.lead, kind: "QUICK_REPLY" });
    if (sentCount >= MAX_QUICK_REPLIES_PER_LEAD) return;

    const loaded = await loadLeadContext(String(welcome.lead));
    if (!loaded || loaded.lead.whatsappOptOut) return;
    const body = renderTemplate(option.reply || "", loaded.ctx);
    const documents = option.sendBrochure ? brochureDocs(loaded.ctx.project) : [];
    if (body || documents.length) {
      await WhatsAppMessage.create({
        business: businessId,
        lead: welcome.lead,
        kind: "QUICK_REPLY",
        quickReplyKey: option.key,
        to: welcome.to,
        jid: welcome.jid || remote,
        body,
        documents,
        status: "QUEUED",
      });
    }

    if (option.notifySales) await notifyTeam(businessId, loaded.lead, option);
  } catch (error: any) {
    logger.warn("[whatsapp] incoming message handling failed", { businessId, error: error?.message });
  }
}

async function notifyTeam(businessId: string, lead: any, option: IQuickReplyOption) {
  const assignee = lead.assignedTo?._id || lead.assignedTo;
  const recipients = assignee
    ? [assignee]
    : (await User.find({ role: "BUSINESS", business: businessId, isActive: true }).select("_id").lean()).map((u: any) => u._id);
  if (!recipients.length) return;
  await Notification.insertMany(
    recipients.map((user: any) => ({
      user,
      type: "WHATSAPP_QUICK_REPLY",
      title: `WhatsApp: ${option.label}`,
      message: `${lead.name || "A lead"}${lead.phone ? ` · ${lead.phone}` : ""} chose "${option.label}" on WhatsApp. Please call them.`,
      entityType: "Lead",
      entityId: String(lead._id),
    })),
  );
}

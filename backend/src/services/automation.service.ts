import { Lead } from "../models/Lead";
import { Business } from "../models/Business";
import { User } from "../models/User";
import { Notification } from "../models/Notification";
import { FollowUp } from "../models/FollowUp";
import { logActivity } from "../utils/activity";
import { chooseRandomSalesperson } from "./leadDelivery.service";
import { emitLeadEvent } from "../sockets";
import { sendMail, isMailConfigured } from "./mail.service";
import { logger } from "../config/logger";
import { env, appUrl } from "../config/env";

type BizSettings = { slaMinutes: number; autoReassignHours: number; dailyDigest: boolean };

async function settingsByBusiness(): Promise<Map<string, BizSettings>> {
  const list = await Business.find({ isActive: true }).select("_id settings").lean();
  return new Map(
    list.map((b: any) => [
      String(b._id),
      {
        slaMinutes: Number(b.settings?.slaMinutes || env.LEAD_SLA_MINUTES),
        autoReassignHours: Number(b.settings?.autoReassignHours || 0),
        dailyDigest: Boolean(b.settings?.dailyDigest),
      },
    ]),
  );
}

/**
 * SLA breach notifications are currently disabled.
 */
export async function processLeadSla(_io: any) {
  return;
}

/**
 * Auto-reassign: when a business enables it, a NEW lead untouched for N hours
 * moves to another available salesperson in the same project.
 */
export async function processAutoReassign(io: any) {
  const settings = await settingsByBusiness();
  for (const [businessId, s] of settings) {
    if (!s.autoReassignHours) continue;
    const cutoff = new Date(Date.now() - s.autoReassignHours * 60 * 60_000);
    const stale = await Lead.find({
      business: businessId,
      status: "NEW",
      deliveryStatus: "RELEASED",
      lastContactAt: { $exists: false },
      assignedTo: { $exists: true },
      assignedAt: { $lte: cutoff },
      businessProject: { $exists: true },
    })
      .limit(50);

    for (const lead of stale) {
      const previous = lead.assignedTo ? String(lead.assignedTo) : undefined;
      const next = await chooseRandomSalesperson(lead.businessProject);
      if (!next || String(next._id) === previous) continue;

      lead.assignedTo = next._id as any;
      lead.assignedAt = new Date();
      lead.assignmentSource = "AUTO";
      lead.slaAlertedAt = undefined;
      lead.slaEscalatedAt = undefined;
      await lead.save();

      await logActivity({
        lead: lead.id,
        actor: String(next._id),
        type: "LEAD_REASSIGNED",
        title: "Lead auto-reassigned",
        description: `Not contacted within ${s.autoReassignHours}h — moved to ${next.name}.`,
      });
      await Notification.create({
        user: next._id,
        type: "NEW_LEAD",
        title: "Lead reassigned to you",
        message: `${lead.name}${lead.phone ? ` · ${lead.phone}` : ""} was reassigned to you because it was not contacted in time.`,
        entityType: "Lead",
        entityId: lead.id,
      });
      if (previous) io?.to(`user:${previous}`).emit("lead_updated", { leadId: lead.id, reason: "UNASSIGNED" });
      emitLeadEvent(io, "new_lead", { lead: lead.toObject() }, { assignedTo: next._id, business: businessId });
    }
  }
}

let lastDigestDate = "";

/** Once a day (08:00–08:59 IST) email business owners who opted in a summary of yesterday. */
export async function processDailyDigests() {
  if (!isMailConfigured()) return;
  const now = new Date();
  const istHour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hour12: false }).format(now));
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
  if (istHour !== 8 || lastDigestDate === today) return;
  lastDigestDate = today;

  const businesses = await Business.find({ isActive: true, "settings.dailyDigest": true }).select("_id name").lean();
  const since = new Date(now.getTime() - 24 * 60 * 60_000);

  for (const b of businesses) {
    try {
      const owners = await User.find({ role: "BUSINESS", business: b._id, isActive: true }).select("email name").lean();
      if (!owners.length) continue;
      const [newLeads, won, uncontacted, overdue] = await Promise.all([
        Lead.countDocuments({ business: b._id, createdAt: { $gte: since } }),
        Lead.countDocuments({ business: b._id, status: "WON", updatedAt: { $gte: since } }),
        Lead.countDocuments({ business: b._id, status: "NEW", lastContactAt: { $exists: false } }),
        FollowUp.countDocuments({
          status: "PENDING",
          scheduledAt: { $lt: now },
          lead: { $in: await Lead.distinct("_id", { business: b._id }) },
        }),
      ]);
      const text = `Good morning,\n\nHere is the last 24 hours for ${b.name}:\n\n• New leads: ${newLeads}\n• Deals won: ${won}\n• Leads still waiting for first contact: ${uncontacted}\n• Overdue follow-ups: ${overdue}\n\nOpen your dashboard: ${appUrl}/business-dashboard\n\n— LeadFlow CRM`;
      for (const o of owners) {
        await sendMail({ to: o.email, subject: `${b.name} · Daily lead summary`, text });
      }
    } catch (error: any) {
      logger.warn("[digest] failed", { business: String(b._id), error: error?.message });
    }
  }
}

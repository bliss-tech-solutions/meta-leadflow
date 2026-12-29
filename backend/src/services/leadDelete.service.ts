import { Types } from "mongoose";
import { Lead } from "../models/Lead";
import { Activity } from "../models/Activity";
import { Call } from "../models/Call";
import { FollowUp } from "../models/FollowUp";
import { Note } from "../models/Note";
import { Notification } from "../models/Notification";
import { LeadDocument } from "../models/Document";
import { WebhookEvent } from "../models/WebhookEvent";
import { WhatsAppMessage } from "../models/WhatsApp";
import { logger } from "../config/logger";

/**
 * Permanently delete leads and everything that only exists for them: history, calls,
 * follow-ups, notes, WhatsApp messages, shared-document records and notifications.
 * The files themselves are kept: lead documents link to project brochures that other
 * leads share. Webhook records are kept as the audit trail of what Meta sent, unlinked.
 */
export async function deleteLeads(ids: (string | Types.ObjectId)[], actorId?: string) {
  const leadIds = await Lead.distinct("_id", { _id: { $in: ids } });
  if (!leadIds.length) return 0;
  const idStrings = leadIds.map(String);

  await Promise.all([
    LeadDocument.deleteMany({ lead: { $in: leadIds } }),
    Activity.deleteMany({ lead: { $in: leadIds } }),
    Call.deleteMany({ lead: { $in: leadIds } }),
    FollowUp.deleteMany({ lead: { $in: leadIds } }),
    Note.deleteMany({ lead: { $in: leadIds } }),
    WhatsAppMessage.deleteMany({ lead: { $in: leadIds } }),
    Notification.deleteMany({ entityType: "Lead", entityId: { $in: idStrings } }),
    WebhookEvent.updateMany({ lead: { $in: leadIds } }, { $unset: { lead: 1 } }),
    Lead.updateMany({ duplicateOf: { $in: leadIds } }, { $unset: { duplicateOf: 1 } }),
  ]);
  const { deletedCount } = await Lead.deleteMany({ _id: { $in: leadIds } });
  logger.info("[leads] deleted", { count: deletedCount, by: actorId });
  return deletedCount;
}

import { FollowUp } from "../models/FollowUp";
import { Notification } from "../models/Notification";
import { User } from "../models/User";
import { logActivity } from "../utils/activity";
import { formatDateTimeIST, relativeDateTimeIST } from "../utils/datetime";
import { logger } from "../config/logger";

/**
 * Send a follow-up reminder once the appointment's exact 24-hour reminder time
 * has been reached. The job runs every minute; the atomic claim on
 * reminder24hSentAt prevents duplicates. If the server was asleep at that moment,
 * the reminder goes out on the next run, as long as the appointment is still ahead.
 */
export async function processFollowupReminders(io: any) {
  const now = new Date();
  const failed: unknown[] = [];
  let processed = 0;

  // Process in small batches so a busy CRM does not hold the event loop.
  for (let i = 0; i < 200; i += 1) {
    const due = await FollowUp.findOneAndUpdate(
      {
        status: "PENDING",
        scheduledAt: { $gt: now },
        $and: [
          {
            $or: [
              { reminderAt: { $lte: now } },
              // Backward compatibility for follow-ups created before reminderAt existed.
              {
                reminderAt: { $exists: false },
                scheduledAt: { $gt: now, $lte: new Date(now.getTime() + 24 * 60 * 60 * 1000) },
              },
            ],
          },
          {
            $or: [
              { reminder24hSentAt: { $exists: false } },
              { reminder24hSentAt: null },
            ],
          },
        ],
      },
      {
        $set: { reminder24hSentAt: now },
      },
      { new: true },
    )
      .populate("lead", "name phone email")
      .populate("user", "name email")
      .lean();

    if (!due) break;

    // Backfill reminderAt for old records without changing their appointment.
    if (!due.reminderAt) {
      await FollowUp.updateOne(
        { _id: due._id, reminderAt: { $exists: false } },
        { $set: { reminderAt: new Date(new Date(due.scheduledAt).getTime() - 24 * 60 * 60 * 1000) } },
      );
    }

    if (!due.lead) continue; // the lead was deleted
    try {
      await sendReminder(io, due);
      processed += 1;
    } catch (error: any) {
      failed.push(due._id);
      logger.error("[followup] 24h reminder failed; will retry", { followUpId: String(due._id), error: error?.message });
    }
  }
  // Release failed claims after the loop so the next run retries them.
  if (failed.length) await FollowUp.updateMany({ _id: { $in: failed } }, { $unset: { reminder24hSentAt: 1 } });

  return processed;
}

async function sendReminder(io: any, followup: any) {
  const ownerId = String(followup.user?._id ?? followup.user);
  const leadId = String(followup.lead?._id ?? followup.lead);
  const leadName = followup.lead?.name || "Lead";
  const when = relativeDateTimeIST(followup.scheduledAt);

  const recipients = await User.find({
    isActive: true,
    $or: [{ role: { $in: ["ADMIN", "MANAGER"] } }, { _id: ownerId }],
  }).select("_id").lean();

  await Notification.insertMany(
    recipients.map((user) => ({
      user: user._id,
      type: "FOLLOWUP_REMINDER",
      title: "Follow-up reminder",
      message: `${leadName} has a ${followup.type} follow-up ${when}.`,
      entityType: "Lead",
      entityId: leadId,
    })),
  );

  // Already notified: a failed timeline entry must not trigger a second reminder.
  await logActivity({
    lead: leadId,
    type: "FOLLOWUP_REMINDER",
    title: "24-hour follow-up reminder sent",
    description: `Reminder sent for ${formatDateTimeIST(followup.scheduledAt)}.`,
    metadata: { followUpId: String(followup._id) },
  }).catch((error: any) => logger.warn("[followup] activity log failed", { error: error?.message }));

  if (io) {
    const payload = { followUp: followup, action: "REMINDER" };
    io.to("role:ADMIN").emit("followup_reminder", payload);
    io.to(`user:${ownerId}`).emit("followup_reminder", payload);
  }
}

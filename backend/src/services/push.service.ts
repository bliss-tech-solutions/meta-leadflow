import { Types } from "mongoose";
type ExpoSdk = typeof import("expo-server-sdk", { with: { "resolution-mode": "import" } });
type ExpoPushMessage = import("expo-server-sdk", { with: { "resolution-mode": "import" } }).ExpoPushMessage;
type ExpoPushTicket = import("expo-server-sdk", { with: { "resolution-mode": "import" } }).ExpoPushTicket;
import { PushToken } from "../models/PushToken";
import { User } from "../models/User";
import { logger } from "../config/logger";

// expo-server-sdk is ESM-only; the API compiles to CommonJS, so load it lazily.
let sdk: Promise<{ Expo: ExpoSdk["Expo"]; client: InstanceType<ExpoSdk["Expo"]> }> | null = null;
function getExpo() {
  if (!sdk) {
    sdk = import("expo-server-sdk").then((m) => ({
      Expo: m.Expo,
      client: new m.Expo({ accessToken: process.env.EXPO_ACCESS_TOKEN || undefined }),
    }));
  }
  return sdk;
}

/** Expo push tokens look like ExponentPushToken[xxxx] / ExpoPushToken[xxxx]. */
export function isExpoPushToken(token: unknown) {
  return typeof token === "string" && /^Expo(nent)?PushToken\[[^\]]+\]$/.test(token);
}

export type PushCategory = "newLead" | "assignment" | "followup" | "mention" | "whatsapp" | "activity" | "system";

interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, unknown>;
  sound?: "default" | null;
  badge?: number;
  /** Android notification channel (created by the apps): leads | reminders | system */
  channelId?: string;
  category?: PushCategory;
  /** iOS: time-sensitive alerts break through Focus modes. */
  timeSensitive?: boolean;
}

/** Map a notification `type` to a user-controllable category and an Android channel. */
export function categorize(type: string): { category: PushCategory; channelId: string; timeSensitive: boolean } {
  const t = String(type || "").toUpperCase();
  if (t === "NEW_LEAD" || t === "HELD_LEAD_RELEASED") return { category: "newLead", channelId: "leads", timeSensitive: true };
  if (t.startsWith("LEAD_ASSIGNED") || t === "LEAD_REASSIGNED") return { category: "assignment", channelId: "leads", timeSensitive: true };
  if (t.startsWith("FOLLOWUP")) return { category: "followup", channelId: "reminders", timeSensitive: true };
  if (t === "MENTION") return { category: "mention", channelId: "leads", timeSensitive: false };
  // A lead asked for a call / site visit on WhatsApp: as urgent as a new lead.
  if (t === "WHATSAPP_QUICK_REPLY") return { category: "whatsapp", channelId: "leads", timeSensitive: true };
  if (t.startsWith("WHATSAPP")) return { category: "whatsapp", channelId: "system", timeSensitive: false };
  if (t === "CALL_LOGGED") return { category: "activity", channelId: "system", timeSensitive: false };
  return { category: "system", channelId: "system", timeSensitive: false };
}

/**
 * Register or update an Expo push token for a user. A token belongs to exactly
 * one user — if another account signs in on the same phone, it moves.
 */
type PushRegistration = {
  userId: string | Types.ObjectId;
  token: string;
  platform?: "ios" | "android" | "web";
  app?: "ADMIN" | "PARTNER" | "SALES" | "ALL";
  deviceName?: string;
};

/** Registrations being saved now: identical requests arriving together share one. */
const registrations = new Map<string, ReturnType<typeof savePushToken>>();

export function registerPushToken(params: PushRegistration) {
  const key = [params.userId, params.token, params.platform, params.app].join("|");
  let saving = registrations.get(key);
  if (!saving) {
    saving = savePushToken(params).finally(() => registrations.delete(key));
    registrations.set(key, saving);
  }
  return saving;
}

async function savePushToken(params: PushRegistration) {
  const { userId, token, platform = "android", app = "ALL", deviceName } = params;
  if (!token || typeof token !== "string" || !isExpoPushToken(token)) {
    throw Object.assign(new Error("Invalid Expo push token"), { statusCode: 400 });
  }

  // Older app versions can send the same registration many times a second: nothing to update.
  const recent = await PushToken.findOne({
    user: userId,
    token,
    platform,
    app,
    isActive: true,
    lastUsedAt: { $gte: new Date(Date.now() - 60_000) },
  });
  if (recent) return recent;

  await PushToken.deleteMany({ token, user: { $ne: userId } });
  const record = await PushToken.findOneAndUpdate(
    { user: userId, token },
    { $set: { platform, app, deviceName, isActive: true, lastUsedAt: new Date() } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  logger.info("[push] token registered", { userId: String(userId), platform, app });
  return record;
}

export async function unregisterPushToken(userId: string | Types.ObjectId, token: string) {
  return PushToken.deleteOne({ user: userId, token });
}

/**
 * Delivery errors are logged with the target app so a misconfigured app is obvious
 * (e.g. InvalidCredentials = the FCM V1 key is not uploaded to that app's EAS project).
 */
function pushErrorHint(app: string | undefined, error?: string) {
  return error === "InvalidCredentials"
      ? `Upload the FCM V1 service-account key for the ${app === "ADMIN" ? "LeadFlow Admin" : "LeadFlow Partner"} EAS project (eas credentials -p android).`
      : error === "MismatchSenderId"
        ? "google-services.json in the app build does not match the FCM key uploaded to EAS."
        : undefined;
}

function logPushError(stage: "send" | "receipt", app: string | undefined, error?: string, message?: string) {
  logger.warn(`[push] ${stage} error`, { app: app || "unknown", error, message, hint: pushErrorHint(app, error) });
}

/** Tickets waiting for a delivery receipt: receiptId -> token. */
const pendingReceipts = new Map<string, string>();

export interface PushResult {
  /** Registered devices the push was addressed to. */
  devices: number;
  /** Devices for which Expo accepted the message. */
  accepted: number;
  /** Human-readable reasons for the devices that failed. */
  errors: string[];
}

/**
 * Send a push to one or many users, honouring each user's notification preferences
 * and only targeting the app that matches the user's role.
 */
export async function sendPushNotification(
  userIds: (string | Types.ObjectId)[] | string | Types.ObjectId,
  payload: PushPayload,
): Promise<PushResult> {
  const result: PushResult = { devices: 0, accepted: 0, errors: [] };
  const ids = (Array.isArray(userIds) ? userIds : [userIds]).map(String);
  if (!ids.length) return result;

  const users = await User.find({ _id: { $in: ids }, isActive: true }).select("_id role notificationPrefs").lean();
  const allowed = users.filter((u: any) => {
    if (!payload.category) return true;
    const prefs = u.notificationPrefs || {};
    const value = prefs[payload.category];
    return value === undefined ? payload.category !== "activity" : Boolean(value);
  });
  if (!allowed.length) return result;

  const appFor = (role: string) => (role === "ADMIN" || role === "MANAGER" ? ["ADMIN", "ALL"] : ["PARTNER", "SALES", "ALL"]);
  const tokens: { token: string; app?: string }[] = [];
  for (const u of allowed as any[]) {
    const docs = await PushToken.find({ user: u._id, isActive: true, app: { $in: appFor(u.role) } }).select("token app").lean();
    tokens.push(...(docs as any[]));
  }
  if (!tokens.length) {
    logger.info("[push] no registered device for recipients", { users: allowed.length, roles: [...new Set(allowed.map((u: any) => u.role))] });
  }
  const appByToken = new Map(tokens.map((t) => [t.token, t.app || "ALL"]));

  const messages: ExpoPushMessage[] = tokens
    .filter((t) => isExpoPushToken(t.token))
    .map((t) => ({
      to: t.token,
      title: payload.title,
      body: payload.body,
      data: payload.data || {},
      sound: payload.sound === null ? null : "default",
      badge: payload.badge,
      priority: "high",
      channelId: payload.channelId || "leads",
      ...(payload.timeSensitive ? { interruptionLevel: "time-sensitive" as const } : {}),
    }));
  result.devices = messages.length;
  if (!messages.length) return result;

  const { client } = await getExpo();

  const handleTickets = async (chunk: ExpoPushMessage[], tickets: ExpoPushTicket[]) => {
    for (let i = 0; i < tickets.length; i++) {
      const ticket = tickets[i];
      const token = String(chunk[i]?.to);
      if (ticket.status === "ok") {
        result.accepted++;
        pendingReceipts.set(ticket.id, token);
        continue;
      }
      result.errors.push(pushErrorHint(appByToken.get(token), ticket.details?.error) || ticket.message || "Push rejected");
      if (ticket.details?.error === "DeviceNotRegistered") {
        await PushToken.updateMany({ token }, { $set: { isActive: false } });
      } else {
        logPushError("send", appByToken.get(token), ticket.details?.error, ticket.message);
      }
    }
  };

  for (const chunk of client.chunkPushNotifications(messages)) {
    try {
      await handleTickets(chunk, await client.sendPushNotificationsAsync(chunk));
    } catch (error: any) {
      // Expo rejects a whole request whose tokens belong to different EAS projects
      // (e.g. phones on the old and the new app build). Re-send one request per project.
      if (error?.code === "PUSH_TOO_MANY_EXPERIENCE_IDS" && error?.details && typeof error.details === "object") {
        const groups = Object.values(error.details as Record<string, string[]>);
        logger.warn("[push] tokens span several Expo projects; sending per project", { projects: Object.keys(error.details) });
        for (const tokensOfProject of groups) {
          const set = new Set(tokensOfProject);
          const sub = chunk.filter((m) => set.has(String(m.to)));
          if (!sub.length) continue;
          try {
            await handleTickets(sub, await client.sendPushNotificationsAsync(sub));
          } catch (inner: any) {
            result.errors.push(inner?.message || "Push send failed");
            logger.error("[push] send failed", { error: inner?.message, code: inner?.code });
          }
        }
      } else {
        result.errors.push(error?.message || "Push send failed");
        logger.error("[push] send failed", { error: error?.message, code: error?.code });
      }
    }
  }
  return result;
}

/**
 * Check delivery receipts (Expo makes them available ~15 min after sending)
 * and disable tokens of uninstalled apps. Run every 15 minutes.
 */
export async function processPushReceipts() {
  if (!pendingReceipts.size) return;
  const ids = [...pendingReceipts.keys()];
  const { client } = await getExpo();
  for (const chunk of client.chunkPushNotificationReceiptIds(ids)) {
    try {
      const receipts = await client.getPushNotificationReceiptsAsync(chunk);
      for (const [id, receipt] of Object.entries(receipts)) {
        const token = pendingReceipts.get(id);
        pendingReceipts.delete(id);
        if (receipt.status === "error") {
          if (receipt.details?.error === "DeviceNotRegistered" && token) {
            await PushToken.updateMany({ token }, { $set: { isActive: false } });
          } else {
            const tokenDoc: any = token ? await PushToken.findOne({ token }).select("app").lean() : null;
            logPushError("receipt", tokenDoc?.app, receipt.details?.error, receipt.message);
          }
        }
      }
    } catch (error: any) {
      logger.warn("[push] receipt check failed", { error: error?.message });
    }
  }
  // Never let the map grow unbounded if receipts are unavailable.
  if (pendingReceipts.size > 50_000) pendingReceipts.clear();
}

/**
 * Called for every stored Notification (see models/Notification.ts hook):
 * turns in-app notifications into phone pushes with a deep link.
 */
export async function pushForNotifications(docs: { user: unknown; type: string; title: string; message: string; entityType?: string; entityId?: string }[]) {
  // Group identical notifications so one push call fans out to many users.
  const groups = new Map<string, { users: string[]; doc: (typeof docs)[number] }>();
  for (const d of docs) {
    const key = `${d.type}|${d.title}|${d.message}|${d.entityType}|${d.entityId}`;
    const g = groups.get(key) || { users: [], doc: d };
    g.users.push(String(d.user));
    groups.set(key, g);
  }
  for (const { users, doc } of groups.values()) {
    const { category, channelId, timeSensitive } = categorize(doc.type);
    const path =
      doc.entityType === "Lead" && doc.entityId
        ? `/leads/${doc.entityId}`
        : doc.type.startsWith("WHATSAPP")
          ? "/whatsapp"
          : doc.type === "UNASSIGNED_LEADS"
            ? "/leads"
            : "/notifications";
    await sendPushNotification(users, {
      title: doc.title,
      body: doc.message,
      category,
      channelId,
      timeSensitive,
      data: { type: doc.type, entityType: doc.entityType, entityId: doc.entityId, path },
    });
  }
}

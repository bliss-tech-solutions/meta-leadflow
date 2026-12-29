import { PlatformSetting } from "../../models/PlatformSetting";
import { Business } from "../../models/Business";
import { env } from "../../config/env";

/**
 * Daily WhatsApp message limit, set by an admin: one default for every business, and an
 * optional limit for a single business that overrides it. It protects each number from
 * being flagged as spam. Read often (the send queue checks it every second), so cached.
 */
export const DAILY_LIMIT_MIN = 1;
export const DAILY_LIMIT_MAX = 1000;
const KEY = "whatsapp.dailyLimit";
const CACHE_MS = 30_000;

let defaultCache: { value: number; at: number } | null = null;
const businessCache = new Map<string, { value: number | null; at: number }>();

const valid = (n: unknown) => (typeof n === "number" && Number.isInteger(n) && n >= DAILY_LIMIT_MIN && n <= DAILY_LIMIT_MAX ? n : null);

/** The limit for every business without its own. Falls back to WA_DAILY_LIMIT. */
export async function defaultDailyLimit() {
  if (defaultCache && Date.now() - defaultCache.at < CACHE_MS) return defaultCache.value;
  const doc = await PlatformSetting.findOne({ key: KEY }).select("value").lean();
  const value = valid(doc?.value) ?? env.WA_DAILY_LIMIT;
  defaultCache = { value, at: Date.now() };
  return value;
}

/** A business's own limit, or null when it uses the default. */
export async function businessDailyLimit(businessId: string) {
  const hit = businessCache.get(businessId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const b: any = await Business.findById(businessId).select("settings.whatsappDailyLimit").lean();
  const value = valid(b?.settings?.whatsappDailyLimit);
  businessCache.set(businessId, { value, at: Date.now() });
  return value;
}

export async function dailyLimitFor(businessId: string) {
  return (await businessDailyLimit(businessId)) ?? (await defaultDailyLimit());
}

export async function setDefaultDailyLimit(limit: number, userId?: string) {
  await PlatformSetting.updateOne({ key: KEY }, { $set: { value: limit, updatedBy: userId } }, { upsert: true });
  defaultCache = null;
}

/** null = use the default again. */
export async function setBusinessDailyLimit(businessId: string, limit: number | null) {
  const update = limit === null ? { $unset: { "settings.whatsappDailyLimit": 1 } } : { $set: { "settings.whatsappDailyLimit": limit } };
  const res = await Business.updateOne({ _id: businessId }, update);
  businessCache.delete(businessId);
  return res.matchedCount > 0;
}

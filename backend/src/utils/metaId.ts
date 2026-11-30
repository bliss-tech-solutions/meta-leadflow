/**
 * Meta id normalisation.
 *
 * Meta Lead Ads CSV exports (and some middleware such as LeadSync / Zapier) prefix ids:
 *   lead "l:123", ad "ag:123", ad set "as:123", campaign "c:123", form "f:123",
 *   page "pg:123", phone "p:+91...". Spreadsheet tools may also add quotes, a leading
 *   apostrophe ("'1089981983542272") or a trailing ".0".
 * Everything is stored as the bare id so webhook, LeadSync and CSV leads match each other
 * and the project Meta sources.
 */

const META_PREFIX = /^(?:l|lead|leadgen|ag|ad|as|adset|ad_set|c|campaign|f|form|pg|page|p|phone)\s*[:=]\s*/i;

/** Clean any Meta id-like value: "f:1089981983542272" → "1089981983542272". */
export function cleanMetaId(value: unknown): string {
  if (value === undefined || value === null) return "";
  let s = String(value).trim();
  // Surrounding quotes / Excel text marker.
  s = s.replace(/^["'`]+|["'`]+$/g, "").trim();
  // Prefix may be repeated by broken exports ("f:f:123").
  for (let i = 0; i < 3 && META_PREFIX.test(s); i++) s = s.replace(META_PREFIX, "").trim();
  // Numeric id exported as a float ("1089981983542272.0").
  if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, "");
  return s;
}

/** Same as cleanMetaId but returns undefined for empty values (for optional fields). */
export function cleanMetaIdOrUndefined(value: unknown): string | undefined {
  return cleanMetaId(value) || undefined;
}

/** Phone from a Meta export: "p:+918141643559" → "+918141643559". */
export function cleanMetaPhone(value: unknown): string {
  return cleanMetaId(value);
}

/**
 * Values to match a stored id against, including legacy prefixed forms that may
 * already exist in the database (e.g. a project source saved as "f:123").
 */
export function metaIdVariants(id: string, kind: "form" | "page" | "lead" | "ad" | "adset" | "campaign"): string[] {
  const clean = cleanMetaId(id);
  if (!clean) return [];
  const prefix = { form: "f", page: "pg", lead: "l", ad: "ag", adset: "as", campaign: "c" }[kind];
  return Array.from(new Set([clean, `${prefix}:${clean}`]));
}

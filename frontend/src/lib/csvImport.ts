/**
 * CSV import helpers for the Leads "Import" modal.
 *
 * Handles plain spreadsheets as well as Meta (Facebook / Instagram) Lead Ads exports,
 * which are UTF-16 encoded, tab separated and prefix ids/phones ("l:123", "p:+91...").
 */

export type ImportField = { name: string; values: string[] };

export type ImportRow = {
  name: string;
  phone: string;
  email: string;
  campaign: string;
  notes: string;
  metaLeadId?: string;
  createdTime?: string;
  formId?: string;
  formName?: string;
  adId?: string;
  adName?: string;
  adSetId?: string;
  adSetName?: string;
  campaignId?: string;
  pageId?: string;
  pageName?: string;
  platform?: string;
  isOrganic?: string;
  fieldData?: ImportField[];
};

export const TARGETS = [
  { key: "name", label: "Name", max: 120, guess: ["name", "full name", "full_name", "customer", "lead name", "customer name"] },
  { key: "phone", label: "Phone", max: 30, guess: ["phone", "mobile", "phone number", "phone_number", "contact", "whatsapp", "mobile number", "contact number"] },
  { key: "email", label: "Email", max: 160, guess: ["email", "e-mail", "email address", "email_address"] },
  { key: "campaign", label: "Campaign", max: 120, guess: ["campaign", "campaign name", "campaign_name", "source"] },
  { key: "notes", label: "Notes", max: 2000, guess: ["notes", "note", "remarks", "comment", "comments", "requirement"] },
] as const;

export type TargetKey = (typeof TARGETS)[number]["key"];

/** Meta export system columns → import row keys (everything else is a form question). */
const META_SYSTEM_COLUMNS: Record<string, keyof ImportRow | null> = {
  id: "metaLeadId",
  created_time: "createdTime",
  ad_id: "adId",
  ad_name: "adName",
  adset_id: "adSetId",
  adset_name: "adSetName",
  campaign_id: "campaignId",
  campaign_name: null, // mapped through the Campaign target
  form_id: "formId",
  form_name: "formName",
  page_id: "pageId",
  page_name: "pageName",
  is_organic: "isOrganic",
  platform: "platform",
  lead_status: null,
  full_name: null,
  phone_number: null,
  email: null,
};

/** Decode bytes, detecting UTF-16 LE/BE (Meta exports) and UTF-8 (with or without BOM). */
export function decodeCsvBytes(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let encoding = "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = "utf-16le";
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = "utf-16be";
  else if (bytes.length > 4) {
    // BOM-less UTF-16: ASCII text has a zero byte in every other position.
    let zeroOdd = 0;
    let zeroEven = 0;
    const n = Math.min(bytes.length, 400);
    for (let i = 0; i < n; i++) if (bytes[i] === 0) (i % 2 ? zeroOdd++ : zeroEven++);
    if (zeroOdd > n / 4) encoding = "utf-16le";
    else if (zeroEven > n / 4) encoding = "utf-16be";
  }
  return new TextDecoder(encoding).decode(bytes).replace(/^﻿/, "");
}

/** Pick the delimiter (tab, comma or semicolon) used most in the header line. */
export function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] || "";
  let best = ",";
  let bestCount = 0;
  for (const d of ["\t", ",", ";"]) {
    let count = 0;
    let inQuotes = false;
    for (const c of firstLine) {
      if (c === '"') inQuotes = !inQuotes;
      else if (!inQuotes && c === d) count++;
    }
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  return best;
}

/** Minimal RFC-4180 parser (quoted fields, escaped quotes, CRLF) with a configurable delimiter. */
export function parseCsv(text: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') inQuotes = false;
      else cell += c;
    } else if (c === '"') inQuotes = true;
    else if (c === delimiter) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

/** Strip Meta export prefixes: "l:123" (lead), "ag:"/"as:"/"c:"/"f:" ids and "p:+91..." phones. */
export function stripMetaPrefix(value: string): string {
  return String(value || "").replace(/^(?:l|ag|as|c|f|p|pg):/i, "").trim();
}

const norm = (h: string) => h.trim().toLowerCase();

export function isMetaExport(headers: string[]): boolean {
  const h = headers.map(norm);
  return h.includes("form_id") || (h.includes("id") && h.includes("created_time") && h.includes("form_name"));
}

/** Auto-detect which column feeds each target field. */
export function guessMapping(headers: string[]): Partial<Record<TargetKey, number>> {
  const mapping: Partial<Record<TargetKey, number>> = {};
  const h = headers.map(norm);
  for (const t of TARGETS) {
    const idx = h.findIndex((x) => (t.guess as readonly string[]).includes(x));
    if (idx >= 0) mapping[t.key] = idx;
  }
  return mapping;
}

/** Turn "your_preferred_budget?" into "your preferred budget?" for display. */
export function prettyQuestion(name: string): string {
  return name.replace(/_/g, " ").replace(/\s+/g, " ").trim();
}

/** Build the API rows from parsed CSV data. */
export function buildImportRows(
  headers: string[],
  dataRows: string[][],
  mapping: Partial<Record<TargetKey, number>>,
): ImportRow[] {
  const meta = isMetaExport(headers);
  const h = headers.map(norm);
  const mappedIdx = new Set(Object.values(mapping));

  return dataRows.map((r) => {
    const cellAt = (i: number | undefined) => (i === undefined ? "" : String(r[i] ?? "").trim());
    const row: ImportRow = { name: "", phone: "", email: "", campaign: "", notes: "" };
    for (const t of TARGETS) {
      let v = cellAt(mapping[t.key]);
      if (t.key === "phone") v = stripMetaPrefix(v);
      row[t.key] = v.slice(0, t.max);
    }
    if (!meta) return row;

    const fieldData: ImportField[] = [];
    h.forEach((col, i) => {
      if (mappedIdx.has(i)) return;
      const value = cellAt(i);
      if (col in META_SYSTEM_COLUMNS) {
        const key = META_SYSTEM_COLUMNS[col];
        if (key && value) (row as any)[key] = value.slice(0, 200);
        return;
      }
      // Any other column is a lead form question (budget, configuration, city, ...).
      if (value && fieldData.length < 40) {
        fieldData.push({ name: headers[i].trim().slice(0, 200), values: [value.slice(0, 500)] });
      }
    });
    row.fieldData = fieldData;
    return row;
  });
}

/** Read a File into headers + data rows. Throws a user-facing Error on problems. */
export async function readCsvFile(file: File): Promise<{ headers: string[]; rows: string[][] }> {
  if (file.size > 15 * 1024 * 1024) throw new Error("File is larger than 15 MB");
  const text = decodeCsvBytes(await file.arrayBuffer());
  const parsed = parseCsv(text, detectDelimiter(text));
  if (parsed.length < 2) throw new Error("The file has no data rows");
  return { headers: parsed[0].map((x) => x.trim()), rows: parsed.slice(1) };
}

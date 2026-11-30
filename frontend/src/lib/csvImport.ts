/**
 * CSV import helpers for the Leads "Import" modal.
 *
 * Handles plain spreadsheets as well as Meta (Facebook / Instagram) Lead Ads exports,
 * which are UTF-16 encoded, tab separated and prefix ids/phones ("l:123", "p:+91...").
 * Columns are auto-mapped by header name (any spacing / case / punctuation) and, for
 * phone and email, by looking at the cell contents when the header is unknown.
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
  adId?: string;
  adName?: string;
  adSetId?: string;
  adSetName?: string;
  campaignId?: string;
  formId?: string;
  formName?: string;
  pageId?: string;
  pageName?: string;
  platform?: string;
  isOrganic?: string;
  fieldData?: ImportField[];
};

export type FieldKey = Exclude<keyof ImportRow, "fieldData">;
export type Mapping = Partial<Record<FieldKey, number>>;

type FieldDef = { key: FieldKey; label: string; group: "contact" | "source"; max: number; aliases: string[] };

/** Every lead field the importer can fill. Aliases are compared after normalising headers. */
export const FIELDS: FieldDef[] = [
  { key: "name", label: "Name", group: "contact", max: 120, aliases: ["fullname", "name", "leadname", "customername", "customer", "clientname", "contactname"] },
  { key: "phone", label: "Phone", group: "contact", max: 30, aliases: ["phonenumber", "phone", "mobile", "mobilenumber", "mobileno", "phoneno", "contactnumber", "contactno", "contact", "whatsapp", "whatsappnumber", "cell", "cellphone"] },
  { key: "email", label: "Email", group: "contact", max: 160, aliases: ["email", "emailaddress", "emailid", "mail", "eMail"] },
  { key: "campaign", label: "Campaign", group: "contact", max: 120, aliases: ["campaignname", "campaign"] },
  { key: "notes", label: "Notes", group: "contact", max: 2000, aliases: ["notes", "note", "remarks", "remark", "comment", "comments", "requirement", "message"] },
  { key: "metaLeadId", label: "Lead ID", group: "source", max: 64, aliases: ["id", "leadid", "leadgenid", "metaleadid"] },
  { key: "createdTime", label: "Created time", group: "source", max: 40, aliases: ["createdtime", "createdat", "created", "createddate", "leaddate", "date", "submittedat", "submittedon", "timestamp"] },
  { key: "adId", label: "Ad ID", group: "source", max: 64, aliases: ["adid"] },
  { key: "adName", label: "Ad name", group: "source", max: 200, aliases: ["adname", "ad"] },
  { key: "adSetId", label: "Ad set ID", group: "source", max: 64, aliases: ["adsetid", "adgroupid"] },
  { key: "adSetName", label: "Ad set name", group: "source", max: 200, aliases: ["adsetname", "adset", "adgroupname"] },
  { key: "campaignId", label: "Campaign ID", group: "source", max: 64, aliases: ["campaignid"] },
  { key: "formId", label: "Form ID", group: "source", max: 64, aliases: ["formid"] },
  { key: "formName", label: "Form name", group: "source", max: 160, aliases: ["formname", "form"] },
  { key: "platform", label: "Platform", group: "source", max: 20, aliases: ["platform"] },
  { key: "pageId", label: "Page ID", group: "source", max: 64, aliases: ["pageid"] },
  { key: "pageName", label: "Page name", group: "source", max: 160, aliases: ["pagename", "page"] },
  { key: "isOrganic", label: "Organic", group: "source", max: 10, aliases: ["isorganic", "organic"] },
];

export const CONTACT_FIELDS = FIELDS.filter((f) => f.group === "contact");
export const SOURCE_FIELDS = FIELDS.filter((f) => f.group === "source");

/** Columns that carry no useful lead information and are not saved as answers. */
const IGNORED_COLUMNS = new Set(["leadstatus", "inboxurl", "isqualified", "qualityscore"]);

/** "Phone Number", "phone_number", " PHONE-NUMBER " → "phonenumber". */
export const normalizeHeader = (h: string) => String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");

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
  for (const d of ["\t", ",", ";", "|"]) {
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
  return String(value || "")
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/^(?:l|lead|ag|ad|as|adset|c|campaign|f|form|pg|page|p|phone)\s*[:=]\s*/i, "")
    .trim();
}

export function isMetaExport(headers: string[]): boolean {
  const h = headers.map(normalizeHeader);
  return h.includes("formid") || (h.includes("id") && h.includes("createdtime") && h.includes("formname"));
}

const looksLikeEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
const looksLikePhone = (v: string) => {
  const s = stripMetaPrefix(v);
  if (!/^\+?[\d\s().-]+$/.test(s)) return false;
  const digits = s.replace(/\D/g, "").length;
  return digits >= 8 && digits <= 13;
};

/** Index of the column whose sample values mostly satisfy `test`, skipping already-used columns. */
function detectByContent(rows: string[][], columns: number, used: Set<number>, test: (v: string) => boolean): number | undefined {
  const sample = rows.slice(0, 50);
  let best: number | undefined;
  let bestScore = 0;
  for (let i = 0; i < columns; i++) {
    if (used.has(i)) continue;
    const values = sample.map((r) => String(r[i] ?? "").trim()).filter(Boolean);
    if (!values.length) continue;
    const score = values.filter(test).length / values.length;
    if (score >= 0.6 && score > bestScore) {
      best = i;
      bestScore = score;
    }
  }
  return best;
}

/** Auto-detect which column feeds each lead field (header names first, then cell contents). */
export function guessMapping(headers: string[], rows: string[][] = []): Mapping {
  const mapping: Mapping = {};
  const norm = headers.map(normalizeHeader);
  const used = new Set<number>();
  const meta = isMetaExport(headers);

  // 1) Exact alias match, in alias priority order ("fullname" beats "name").
  for (const f of FIELDS) {
    // A generic "ID" column (1, 2, 3...) must never become the unique Meta lead id.
    if (f.key === "metaLeadId" && !meta) continue;
    for (const alias of f.aliases.map(normalizeHeader)) {
      const idx = norm.findIndex((h, i) => h === alias && !used.has(i));
      if (idx >= 0) {
        mapping[f.key] = idx;
        used.add(idx);
        break;
      }
    }
  }

  // 2) Loose match for contact fields: header contains the keyword ("Customer Mobile No.").
  const contains: Partial<Record<FieldKey, string[]>> = {
    phone: ["phone", "mobile", "whatsapp", "contactno", "contactnumber"],
    email: ["email", "mail"],
    name: ["fullname", "name"],
  };
  for (const [key, words] of Object.entries(contains) as [FieldKey, string[]][]) {
    if (mapping[key] !== undefined) continue;
    const idx = norm.findIndex(
      (h, i) =>
        !used.has(i) &&
        words.some((w) => h.includes(w)) &&
        !h.endsWith("id") &&
        // First/last name columns are combined into the name instead (see buildImportRows).
        !(key === "name" && /^(first|last|middle|sur)name$/.test(h)),
    );
    if (idx >= 0) {
      mapping[key] = idx;
      used.add(idx);
    }
  }

  // 3) Content detection when headers are unknown.
  if (mapping.email === undefined) {
    const idx = detectByContent(rows, headers.length, used, looksLikeEmail);
    if (idx !== undefined) (mapping.email = idx), used.add(idx);
  }
  if (mapping.phone === undefined) {
    const idx = detectByContent(rows, headers.length, used, looksLikePhone);
    if (idx !== undefined) (mapping.phone = idx), used.add(idx);
  }
  return mapping;
}

/** Turn "your_preferred_budget?" into "your preferred budget?" for display. */
export function prettyQuestion(name: string): string {
  return name.replace(/_/g, " ").replace(/\s+/g, " ").trim();
}

/** Columns not mapped to a lead field — saved on the lead as form answers. */
export function answerColumns(headers: string[], mapping: Mapping): number[] {
  const mapped = new Set(Object.values(mapping));
  const firstLast = new Set(["firstname", "lastname"]);
  return headers
    .map((h, i) => ({ h: normalizeHeader(h), i }))
    .filter(({ h, i }) => h && !mapped.has(i) && !IGNORED_COLUMNS.has(h) && !(mapping.name === undefined && firstLast.has(h)))
    .map(({ i }) => i);
}

/** Build the API rows from parsed CSV data. */
export function buildImportRows(headers: string[], dataRows: string[][], mapping: Mapping): ImportRow[] {
  const norm = headers.map(normalizeHeader);
  const firstIdx = norm.indexOf("firstname");
  const lastIdx = norm.indexOf("lastname");
  const answers = answerColumns(headers, mapping);

  return dataRows.map((r) => {
    const cellAt = (i: number | undefined) => (i === undefined || i < 0 ? "" : String(r[i] ?? "").trim());
    const row: ImportRow = { name: "", phone: "", email: "", campaign: "", notes: "" };
    for (const f of FIELDS) {
      let v = cellAt(mapping[f.key]);
      if (f.key === "phone") v = stripMetaPrefix(v);
      if (v) (row as any)[f.key] = v.slice(0, f.max);
    }
    // "First name" + "Last name" columns when there is no full-name column.
    if (!row.name && (firstIdx >= 0 || lastIdx >= 0)) {
      row.name = `${cellAt(firstIdx)} ${cellAt(lastIdx)}`.trim().slice(0, 120);
    }
    const fieldData: ImportField[] = [];
    for (const i of answers) {
      const value = cellAt(i);
      if (value && fieldData.length < 40) fieldData.push({ name: headers[i].trim().slice(0, 200), values: [value.slice(0, 500)] });
    }
    if (fieldData.length) row.fieldData = fieldData;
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

"use client";

import { useMemo, useState } from "react";
import { FileUp, Loader2, CheckCircle2, Sparkles, AlertTriangle, ChevronDown } from "lucide-react";
import Modal, { btn, field } from "./Modal";
import { api } from "../lib/api";
import {
  CONTACT_FIELDS,
  SOURCE_FIELDS,
  type FieldKey,
  type Mapping,
  answerColumns,
  buildImportRows,
  guessMapping,
  isMetaExport,
  prettyQuestion,
  readCsvFile,
} from "../lib/csvImport";

type Props = { open: boolean; onClose: () => void; onDone: () => void; projects: any[] };

/** Rows sent per request (the API accepts up to 1000). */
const CHUNK_SIZE = 500;
const MAX_ROWS = 10000;

/** Meta adds a dummy "<test lead: ...>" row when a form is tested. */
const isTestLead = (row: string[]) => row.some((c) => /<test lead:/i.test(c));

type ImportResult = {
  created: number;
  duplicates: number;
  failed: number;
  remapped: number;
  unmapped: number;
  skippedTest: number;
  errors: { row: number; message: string }[];
};

/** Preview columns, shown only when mapped. */
const PREVIEW: { key: FieldKey; label: string }[] = [
  { key: "name", label: "Name" },
  { key: "phone", label: "Phone" },
  { key: "email", label: "Email" },
  { key: "campaign", label: "Campaign" },
  { key: "adName", label: "Ad name" },
  { key: "adId", label: "Ad ID" },
  { key: "formName", label: "Form" },
  { key: "platform", label: "Platform" },
  { key: "createdTime", label: "Created" },
];

export default function ImportLeadsModal({ open, onClose, onDone, projects }: Props) {
  const [fileName, setFileName] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [body, setBody] = useState<string[][]>([]);
  const [skippedTest, setSkippedTest] = useState(0);
  const [mapping, setMapping] = useState<Mapping>({});
  const [showSource, setShowSource] = useState(true);
  const [project, setProject] = useState("");
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);

  const metaExport = useMemo(() => isMetaExport(headers), [headers]);

  function reset() {
    setFileName("");
    setHeaders([]);
    setBody([]);
    setSkippedTest(0);
    setMapping({});
    setError("");
    setProgress("");
    setResult(null);
  }

  async function onFile(file?: File) {
    reset();
    if (!file) return;
    try {
      const parsed = await readCsvFile(file);
      const real = parsed.rows.filter((r) => !isTestLead(r));
      if (!real.length) throw new Error("The file has no data rows");
      if (real.length > MAX_ROWS) throw new Error(`Import up to ${MAX_ROWS} rows at a time`);
      setFileName(file.name);
      setHeaders(parsed.headers);
      setBody(real);
      setSkippedTest(parsed.rows.length - real.length);
      setMapping(guessMapping(parsed.headers, real));
    } catch (e: any) {
      setError(e?.message || "Could not read this file");
    }
  }

  const previewRows = useMemo(() => buildImportRows(headers, body.slice(0, 5), mapping), [headers, body, mapping]);
  const answers = useMemo(() => answerColumns(headers, mapping), [headers, mapping]);
  const previewCols = PREVIEW.filter((c) => mapping[c.key] !== undefined);
  const mappedCount = Object.keys(mapping).length;

  function setField(key: FieldKey, value: string) {
    setMapping((m) => {
      const next = { ...m };
      if (value === "") delete next[key];
      else {
        const idx = Number(value);
        // One column feeds one field: unmap it from any other field first.
        (Object.keys(next) as FieldKey[]).forEach((k) => next[k] === idx && delete next[k]);
        next[key] = idx;
      }
      return next;
    });
  }

  async function submit() {
    setError("");
    if (mapping.phone === undefined && mapping.email === undefined) return setError("Map at least the Phone or Email column");
    setBusy(true);
    const total: ImportResult = { created: 0, duplicates: 0, failed: 0, remapped: 0, unmapped: 0, skippedTest, errors: [] };
    try {
      const rows = buildImportRows(headers, body, mapping);
      for (let offset = 0; offset < rows.length; offset += CHUNK_SIZE) {
        setProgress(`Importing ${Math.min(offset + CHUNK_SIZE, rows.length)} of ${rows.length}…`);
        const d = await api("/leads/import", {
          method: "POST",
          body: JSON.stringify({
            businessProject: project,
            skipDuplicates,
            rowOffset: offset,
            rows: rows.slice(offset, offset + CHUNK_SIZE),
          }),
        });
        total.created += d.created || 0;
        total.duplicates += d.duplicates || 0;
        total.failed += d.failed || 0;
        total.remapped += d.remapped || 0;
        total.unmapped += d.unmapped || 0;
        total.errors.push(...(d.errors || []));
      }
      setResult(total);
      onDone();
    } catch (e: any) {
      setError(e?.message || "Import failed");
      if (total.created) {
        setResult(total);
        onDone();
      }
    } finally {
      setBusy(false);
      setProgress("");
    }
  }

  const fieldSelect = (f: { key: FieldKey; label: string }) => (
    <label key={f.key} className="text-[11px] font-semibold text-slate-600">
      <span className="flex items-center gap-1">
        {f.label}
        {mapping[f.key] !== undefined && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" title="Mapped" />}
      </span>
      <select
        value={mapping[f.key] ?? ""}
        onChange={(e) => setField(f.key, e.target.value)}
        className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs"
      >
        <option value="">— Not imported —</option>
        {headers.map((h, i) => (
          <option key={i} value={i}>
            {h || `Column ${i + 1}`}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <Modal
      open={open}
      onClose={() => {
        reset();
        onClose();
      }}
      size="lg"
      title="Import leads from CSV"
      subtitle="Spreadsheets or Meta Lead Ads exports. Columns are matched automatically; duplicates are detected by lead id, phone and email."
      footer={
        result ? (
          <button className={btn.primary} onClick={() => { reset(); onClose(); }}>
            Done
          </button>
        ) : (
          <>
            <button className={btn.secondary} onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button className={btn.primary} onClick={submit} disabled={busy || !body.length}>
              {busy && <Loader2 size={13} className="animate-spin" />} {busy && progress ? progress : `Import ${body.length ? `${body.length} rows` : ""}`}
            </button>
          </>
        )
      }
    >
      {result ? (
        <div className="space-y-3">
          <div className="flex items-center gap-2 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-800">
            <CheckCircle2 size={18} /> Imported <b>{result.created}</b> leads · {result.duplicates} duplicates skipped · {result.failed} failed
            {result.skippedTest > 0 && <> · {result.skippedTest} Meta test lead skipped</>}
          </div>
          {result.remapped > 0 && (
            <div className="flex items-center gap-2 rounded-xl bg-indigo-50 p-3 text-xs text-indigo-800">
              <Sparkles size={14} /> {result.remapped} leads were linked to a business project automatically (matched by form / campaign).
            </div>
          )}
          {result.unmapped > 0 && (
            <div className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-800">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>
                {result.unmapped} leads are not mapped to any business project yet. Create the project (add this Meta form as a
                source, or use the form / campaign name), then click <b>Remap</b> on the Leads page to link them.
              </span>
            </div>
          )}
          {result.errors?.length > 0 && (
            <div className="max-h-40 overflow-y-auto rounded-xl border border-slate-200 p-3 text-xs text-slate-600">
              {result.errors.map((e, i) => (
                <div key={`${e.row}-${i}`}>
                  Row {e.row}: {e.message}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-slate-200 p-6 text-center text-xs text-slate-500 transition hover:border-indigo-300 hover:bg-indigo-50/40">
            <FileUp size={22} className="text-indigo-500" />
            <span>
              {fileName ? (
                <>
                  <b className="text-slate-800">{fileName}</b> · {body.length} rows · {headers.length} columns
                  {skippedTest > 0 && <> · {skippedTest} test lead skipped</>}
                </>
              ) : (
                <>
                  <b className="text-slate-800">Choose a .csv file</b> — first row must contain column names
                </>
              )}
            </span>
            <input
              type="file"
              accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
              className="hidden"
              onChange={(e) => {
                void onFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>

          {headers.length > 0 && (
            <>
              <div className="flex items-start gap-2 rounded-xl bg-indigo-50 p-3 text-xs text-indigo-800">
                <Sparkles size={14} className="mt-0.5 shrink-0" />
                <span>
                  {metaExport ? "Meta Lead Ads export detected. " : ""}
                  <b>{mappedCount}</b> columns matched automatically
                  {answers.length > 0 && (
                    <>
                      {" "}· <b>{answers.length}</b> other column{answers.length === 1 ? "" : "s"} (
                      {answers.slice(0, 3).map((i) => prettyQuestion(headers[i])).join(", ")}
                      {answers.length > 3 ? "…" : ""}) saved as form answers
                    </>
                  )}
                  . Check the mapping below before importing.
                </span>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-xs font-semibold text-slate-700">
                  Project
                  <select value={project} onChange={(e) => setProject(e.target.value)} className={field}>
                    <option value="">{projects.length === 1 ? projects[0].name : "Auto-map by form / campaign"}</option>
                    {projects.map((p) => (
                      <option key={p._id} value={p._id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-2 self-end pb-3 text-xs text-slate-700">
                  <input type="checkbox" checked={skipDuplicates} onChange={(e) => setSkipDuplicates(e.target.checked)} className="h-4 w-4 accent-indigo-600" />
                  Skip leads that already exist
                </label>
              </div>

              <div>
                <p className="mb-1.5 text-xs font-semibold text-slate-700">Contact details</p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">{CONTACT_FIELDS.map(fieldSelect)}</div>
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => setShowSource((v) => !v)}
                  className="mb-1.5 flex items-center gap-1 text-xs font-semibold text-slate-700"
                >
                  <ChevronDown size={13} className={`transition ${showSource ? "" : "-rotate-90"}`} />
                  Lead source (ad, form, campaign)
                  <span className="font-normal text-slate-400">
                    · {SOURCE_FIELDS.filter((f) => mapping[f.key] !== undefined).length} of {SOURCE_FIELDS.length} matched
                  </span>
                </button>
                {showSource && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{SOURCE_FIELDS.map(fieldSelect)}</div>}
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full min-w-[640px] text-left text-[11px]">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      {previewCols.map((c) => (
                        <th key={c.key} className="whitespace-nowrap px-3 py-2 font-semibold">
                          {c.label}
                        </th>
                      ))}
                      {answers.length > 0 && <th className="px-3 py-2 font-semibold">Form answers</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {previewRows.map((r, i) => (
                      <tr key={i} className="border-t border-slate-100 align-top">
                        {previewCols.map((c) => (
                          <td key={c.key} className="max-w-[150px] truncate px-3 py-2 text-slate-700" title={String(r[c.key] ?? "")}>
                            {r[c.key] || <span className="text-slate-300">—</span>}
                          </td>
                        ))}
                        {answers.length > 0 && (
                          <td className="min-w-[200px] px-3 py-2 text-slate-600">
                            {(r.fieldData || []).map((f) => (
                              <div key={f.name} className="truncate" title={`${prettyQuestion(f.name)}: ${f.values.join(", ")}`}>
                                <span className="text-slate-400">{prettyQuestion(f.name)}:</span> {prettyQuestion(f.values.join(", "))}
                              </div>
                            ))}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {error && <div className="rounded-xl bg-rose-50 p-2.5 text-xs text-rose-700">{error}</div>}
        </div>
      )}
    </Modal>
  );
}

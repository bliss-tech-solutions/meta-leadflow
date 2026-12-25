"use client";

import { useCallback, useEffect, useState } from "react";
import { Bell, FileText, Loader2, MessageSquareReply, Plus, RotateCcw, Trash2, Zap } from "lucide-react";
import { btn, field } from "./Modal";
import WhatsAppFooterNote from "./WhatsAppFooterNote";
import { api } from "../lib/api";

type Option = { key: string; label: string; reply: string; sendBrochure: boolean; notifySales: boolean };
type Config = { enabled: boolean; welcomeBody: string; attachBrochure: boolean; quickRepliesEnabled: boolean; quickReplies: Option[]; replyWindowHours: number };

/**
 * Instant WhatsApp "thank you" to every new lead + numbered quick replies.
 * Admins (businessId given) edit the wording; the business owner can switch it on/off.
 */
export default function WhatsAppAutoReplyCard({ businessId }: { businessId?: string }) {
  const q = businessId ? `?business=${encodeURIComponent(businessId)}` : "";
  const [data, setData] = useState<any>(null);
  const [draft, setDraft] = useState<Config | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const d = await api(`/whatsapp-auto/settings${q}`).catch((e: any) => {
      setMsg({ ok: false, text: e?.message || "Could not load" });
      return null;
    });
    if (d) {
      setData(d);
      setDraft(structuredClone(d.config));
    }
  }, [q]);

  useEffect(() => {
    void load();
  }, [load]);

  const flash = (ok: boolean, text: string) => {
    setMsg({ ok, text });
    window.setTimeout(() => setMsg(null), 3500);
  };

  async function save(patch: Partial<Config>, label = "Saved") {
    setBusy("save");
    try {
      await api(`/whatsapp-auto/settings${q}`, { method: "PUT", body: JSON.stringify(patch) });
      await load();
      flash(true, label);
    } catch (e: any) {
      flash(false, e?.message || "Could not save");
    } finally {
      setBusy("");
    }
  }

  async function reset() {
    if (!window.confirm("Restore the default welcome message and quick replies?")) return;
    setBusy("reset");
    try {
      await api(`/whatsapp-auto/reset${q}`, { method: "POST" });
      await load();
      flash(true, "Defaults restored");
    } catch (e: any) {
      flash(false, e?.message || "Could not reset");
    } finally {
      setBusy("");
    }
  }

  if (!data || !draft) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-5 text-xs text-slate-500 shadow-xs">
        {msg ? msg.text : "Loading instant reply settings…"}
      </section>
    );
  }

  const canEdit = Boolean(data.canEdit);
  const setOpt = (i: number, patch: Partial<Option>) =>
    setDraft({ ...draft, quickReplies: draft.quickReplies.map((o, j) => (j === i ? { ...o, ...patch } : o)) });
  const nextKey = () => String([1, 2, 3, 4, 5, 6].find((n) => !draft.quickReplies.some((o) => o.key === String(n))) || "");

  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-amber-50 text-amber-600">
            <Zap size={20} />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">Instant WhatsApp reply to new leads</h3>
            <p className="text-xs text-slate-500">
              Sends a thank-you with project details the moment a lead arrives, then answers numbered quick replies automatically.
            </p>
          </div>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
          <input
            type="checkbox"
            className="h-4 w-4 accent-emerald-600"
            checked={data.config.enabled}
            disabled={busy !== ""}
            onChange={(e) => save({ enabled: e.target.checked }, e.target.checked ? "Instant reply turned on" : "Instant reply turned off")}
          />
          {data.config.enabled ? "On" : "Off"}
        </label>
      </div>

      {!data.whatsappEnabledOnServer && (
        <p className="rounded-xl bg-amber-50 p-2.5 text-xs text-amber-800">WhatsApp is turned off on the server (WA_ENABLED=false), so nothing will be sent.</p>
      )}
      {data.whatsappEnabledOnServer && !data.connected && (
        <p className="rounded-xl bg-amber-50 p-2.5 text-xs text-amber-800">This business&apos;s WhatsApp number is not linked. Messages wait in the queue (up to 6 hours) until it is.</p>
      )}
      {msg && <div className={`rounded-xl p-2.5 text-xs ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          ["Welcomes sent (7 days)", data.stats.welcomesSent7d],
          ["Quick replies (7 days)", data.stats.quickRepliesSent7d],
          ["Waiting to send", data.stats.queued],
          ["Failed (7 days)", data.stats.failed7d],
        ].map(([label, value]) => (
          <div key={String(label)} className="rounded-xl bg-slate-50 p-3">
            <div className="text-lg font-bold text-slate-900">{value}</div>
            <div className="text-[11px] text-slate-500">{label}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Editor (admins) or read-only summary (owner) */}
        <div className="space-y-3">
          {canEdit ? (
            <>
              <label className="block text-xs font-semibold text-slate-700">
                Welcome message
                <textarea
                  className={`${field} min-h-36 font-mono text-xs`}
                  value={draft.welcomeBody}
                  onChange={(e) => setDraft({ ...draft, welcomeBody: e.target.value })}
                  maxLength={3000}
                />
              </label>
              <WhatsAppFooterNote />
              <div className="flex flex-wrap gap-1">
                {(data.variables || []).map((v: any) => (
                  <button
                    key={v.key}
                    type="button"
                    title={v.label}
                    onClick={() => setDraft({ ...draft, welcomeBody: `${draft.welcomeBody}{{${v.key}}}` })}
                    className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 hover:bg-indigo-50 hover:text-indigo-700"
                  >
                    {`{{${v.key}}}`}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-4 text-xs text-slate-700">
                <label className="inline-flex items-center gap-2">
                  <input type="checkbox" className="accent-indigo-600" checked={draft.attachBrochure} onChange={(e) => setDraft({ ...draft, attachBrochure: e.target.checked })} />
                  Attach project brochure
                </label>
                <label className="inline-flex items-center gap-2">
                  <input type="checkbox" className="accent-indigo-600" checked={draft.quickRepliesEnabled} onChange={(e) => setDraft({ ...draft, quickRepliesEnabled: e.target.checked })} />
                  Quick replies
                </label>
                <label className="inline-flex items-center gap-2">
                  Answer replies for
                  <input
                    type="number"
                    min={1}
                    max={720}
                    className="w-16 rounded-lg border border-slate-200 px-2 py-1"
                    value={draft.replyWindowHours}
                    onChange={(e) => setDraft({ ...draft, replyWindowHours: Math.max(1, Math.min(720, Number(e.target.value) || 72)) })}
                  />
                  hours
                </label>
              </div>

              {draft.quickRepliesEnabled && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <b className="text-xs text-slate-700">Quick reply options</b>
                    {draft.quickReplies.length < 6 && (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600"
                        onClick={() => setDraft({ ...draft, quickReplies: [...draft.quickReplies, { key: nextKey(), label: "", reply: "", sendBrochure: false, notifySales: false }] })}
                      >
                        <Plus size={13} /> Add option
                      </button>
                    )}
                  </div>
                  {draft.quickReplies.map((o, i) => (
                    <div key={i} className="space-y-2 rounded-xl border border-slate-200 p-3">
                      <div className="flex items-center gap-2">
                        <select className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs" value={o.key} onChange={(e) => setOpt(i, { key: e.target.value })}>
                          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                            <option key={n} value={String(n)}>{n}</option>
                          ))}
                        </select>
                        <input className="flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs" placeholder="Option label (shown in the menu)" value={o.label} maxLength={60} onChange={(e) => setOpt(i, { label: e.target.value })} />
                        <button type="button" title="Remove option" className="text-slate-400 hover:text-rose-600" onClick={() => setDraft({ ...draft, quickReplies: draft.quickReplies.filter((_, j) => j !== i) })}>
                          <Trash2 size={14} />
                        </button>
                      </div>
                      <textarea className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-[11px]" rows={2} placeholder="Automatic reply (variables allowed)" value={o.reply} maxLength={2000} onChange={(e) => setOpt(i, { reply: e.target.value })} />
                      <div className="flex flex-wrap gap-4 text-[11px] text-slate-600">
                        <label className="inline-flex items-center gap-1.5">
                          <input type="checkbox" className="accent-indigo-600" checked={o.sendBrochure} onChange={(e) => setOpt(i, { sendBrochure: e.target.checked })} />
                          Send brochure
                        </label>
                        <label className="inline-flex items-center gap-1.5">
                          <input type="checkbox" className="accent-indigo-600" checked={o.notifySales} onChange={(e) => setOpt(i, { notifySales: e.target.checked })} />
                          Alert the salesperson to call
                        </label>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <button className={btn.primary} disabled={busy !== ""} onClick={() => save({ welcomeBody: draft.welcomeBody, attachBrochure: draft.attachBrochure, quickRepliesEnabled: draft.quickRepliesEnabled, quickReplies: draft.quickReplies, replyWindowHours: draft.replyWindowHours })}>
                  {busy === "save" ? <Loader2 size={14} className="animate-spin" /> : null} Save message
                </button>
                <button className={btn.secondary} disabled={busy !== ""} onClick={reset}>
                  <RotateCcw size={14} /> Restore defaults
                </button>
              </div>
            </>
          ) : (
            <div className="space-y-2 text-xs text-slate-600">
              <p>The wording is set by your LeadFlow admin. You can turn it on or off.</p>
              <ul className="space-y-1.5">
                <li className="flex items-center gap-2"><FileText size={13} className="text-slate-400" /> Brochure attached: <b>{data.config.attachBrochure ? "Yes" : "No"}</b></li>
                <li className="flex items-center gap-2"><MessageSquareReply size={13} className="text-slate-400" /> Quick replies: <b>{data.config.quickRepliesEnabled ? `${data.config.quickReplies.length} options` : "Off"}</b></li>
                <li className="flex items-center gap-2"><Bell size={13} className="text-slate-400" /> Replies answered for <b>{data.config.replyWindowHours} hours</b> after the welcome</li>
              </ul>
            </div>
          )}
        </div>

        {/* Phone-style preview */}
        <div className="rounded-2xl bg-[#ECE5DD] p-4">
          <p className="mb-2 text-center text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            Preview {data.preview.projectName ? `· ${data.preview.projectName}` : ""} · saved version
          </p>
          <div className="ml-auto max-w-[92%] whitespace-pre-line rounded-xl rounded-tr-sm bg-[#DCF8C6] p-3 text-[12.5px] leading-relaxed text-slate-800 shadow-sm">
            {data.preview.welcome}
          </div>
          {data.config.attachBrochure && (
            <div className="ml-auto mt-1.5 flex max-w-[92%] items-center gap-2 rounded-xl bg-[#DCF8C6] p-2.5 text-xs text-slate-700 shadow-sm">
              <FileText size={16} className="text-rose-600" /> Project brochure (PDF)
            </div>
          )}
          {data.config.quickRepliesEnabled &&
            data.preview.replies.slice(0, 2).map((r: any) => (
              <div key={r.key}>
                <div className="mt-3 max-w-[40%] rounded-xl rounded-tl-sm bg-white p-2 text-xs text-slate-800 shadow-sm">{r.key}</div>
                <div className="ml-auto mt-1.5 max-w-[92%] whitespace-pre-line rounded-xl rounded-tr-sm bg-[#DCF8C6] p-3 text-[12.5px] leading-relaxed text-slate-800 shadow-sm">
                  {r.text || (r.sendBrochure ? "📄 Brochure" : "")}
                  {r.notifySales ? <span className="mt-1 block text-[10px] text-emerald-700">+ salesperson alerted to call</span> : null}
                </div>
              </div>
            ))}
        </div>
      </div>
    </section>
  );
}

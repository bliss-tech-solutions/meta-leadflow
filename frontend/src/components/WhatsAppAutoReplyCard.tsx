"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCheck, Clock3, Loader2, RotateCcw, Send, ShieldCheck, TriangleAlert, Zap } from "lucide-react";
import { btn, field } from "./Modal";
import WhatsAppFooterNote from "./WhatsAppFooterNote";
import WhatsAppText from "./WhatsAppText";
import { api } from "../lib/api";

type Settings = {
  welcomeBody: string;
  usesDefaults: boolean;
  canEdit: boolean;
  whatsappEnabledOnServer: boolean;
  connected: boolean;
  variables: { key: string; label: string }[];
  preview: { welcome: string; footer: string; projectName: string | null; sampleLead: string };
  stats: { sent7d: number; queued: number; failed7d: number; sentToday: number; dailyLimit: number };
};

const STEPS = [
  { title: "A lead arrives", text: "From your Meta ads, website or any connected source." },
  { title: "WhatsApp goes out in seconds", text: "A thank-you is sent from your linked business number." },
  { title: "Your team follows up", text: "The lead knows you received the enquiry and stays connected." },
];

/**
 * Instant WhatsApp thank-you to every new lead. Always on for every business; the
 * business owner sees how it works and how it is doing, an admin can also edit the wording.
 */
export default function WhatsAppAutoReplyCard({ businessId }: { businessId?: string }) {
  const q = businessId ? `?business=${encodeURIComponent(businessId)}` : "";
  const [data, setData] = useState<Settings | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const d: Settings = await api(`/whatsapp-auto/settings${q}`);
      setData(d);
      setDraft(d.welcomeBody);
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "Could not load the instant reply" });
    }
  }, [q]);

  useEffect(() => {
    void load();
  }, [load]);

  const flash = (ok: boolean, text: string) => {
    setMsg({ ok, text });
    window.setTimeout(() => setMsg(null), 3500);
  };

  async function save() {
    setBusy("save");
    try {
      await api(`/whatsapp-auto/settings${q}`, { method: "PUT", body: JSON.stringify({ welcomeBody: draft }) });
      await load();
      flash(true, "Message saved");
    } catch (e: any) {
      flash(false, e?.message || "Could not save");
    } finally {
      setBusy("");
    }
  }

  async function reset() {
    if (!window.confirm("Use the standard thank-you message again?")) return;
    setBusy("reset");
    try {
      await api(`/whatsapp-auto/reset${q}`, { method: "POST" });
      await load();
      flash(true, "Standard message restored");
    } catch (e: any) {
      flash(false, e?.message || "Could not restore");
    } finally {
      setBusy("");
    }
  }

  if (!data) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-5 text-xs text-slate-500 shadow-xs">
        {msg ? msg.text : "Loading instant reply…"}
      </section>
    );
  }

  const { stats } = data;
  const state = !data.whatsappEnabledOnServer ? "off" : data.connected ? "active" : "waiting";
  const pill = {
    active: { label: "Active", cls: "bg-emerald-50 text-emerald-700 ring-emerald-200", dot: "bg-emerald-500" },
    waiting: { label: "Waiting for WhatsApp", cls: "bg-amber-50 text-amber-700 ring-amber-200", dot: "bg-amber-500" },
    off: { label: "Unavailable", cls: "bg-slate-100 text-slate-600 ring-slate-200", dot: "bg-slate-400" },
  }[state];
  const dirty = draft.trim() !== data.welcomeBody.trim();

  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-emerald-50 text-emerald-600">
            <Zap size={19} />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">Instant WhatsApp reply</h3>
            <p className="text-xs text-slate-500">Every new lead gets a thank-you on WhatsApp within seconds, automatically.</p>
          </div>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-bold ring-1 ${pill.cls}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${pill.dot}`} /> {pill.label}
        </span>
      </div>

      <div className="grid gap-6 p-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-5">
          {state === "waiting" && (
            <div className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-2.5 text-xs text-amber-900">
                <TriangleAlert size={16} className="mt-0.5 shrink-0" />
                <span>
                  <b>Link your WhatsApp number to start.</b> Until it is linked, new replies wait in the queue for up to 6 hours.
                </span>
              </div>
              {!businessId && (
                <button onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} className={`${btn.whatsapp} shrink-0`}>
                  Link WhatsApp
                </button>
              )}
            </div>
          )}
          {state === "off" && (
            <div className="rounded-xl bg-slate-50 p-3.5 text-xs text-slate-600">WhatsApp is turned off on the server, so nothing is sent right now.</div>
          )}
          {msg && <div className={`rounded-xl p-2.5 text-xs ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}

          {/* How it works */}
          <ol className="grid gap-3 sm:grid-cols-3">
            {STEPS.map((s, i) => (
              <li key={s.title} className="rounded-xl border border-slate-100 bg-slate-50/60 p-3">
                <span className="grid h-6 w-6 place-items-center rounded-full bg-emerald-600 text-[11px] font-bold text-white">{i + 1}</span>
                <b className="mt-2 block text-xs text-slate-900">{s.title}</b>
                <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-500">{s.text}</span>
              </li>
            ))}
          </ol>

          {/* Numbers */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              { label: "Sent · last 7 days", value: stats.sent7d, Icon: CheckCheck, tone: "text-emerald-600" },
              { label: "Sent today", value: `${stats.sentToday} / ${stats.dailyLimit}`, Icon: Send, tone: "text-sky-600" },
              { label: "Waiting to send", value: stats.queued, Icon: Clock3, tone: "text-amber-600" },
              { label: "Failed · last 7 days", value: stats.failed7d, Icon: TriangleAlert, tone: stats.failed7d ? "text-rose-600" : "text-slate-400" },
            ].map(({ label, value, Icon, tone }) => (
              <div key={label} className="rounded-xl border border-slate-100 p-3">
                <Icon size={14} className={tone} />
                <div className="mt-1.5 text-lg font-bold tabular-nums text-slate-900">{value}</div>
                <div className="text-[11px] text-slate-500">{label}</div>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-slate-400">
            &ldquo;Sent today&rdquo; counts every WhatsApp message from this number against the daily limit of {stats.dailyLimit}, which protects it from being flagged as spam.
          </p>

          {data.canEdit ? (
            <div className="space-y-2.5 rounded-xl border border-slate-200 p-4">
              <div className="flex items-center justify-between">
                <b className="text-xs text-slate-800">Message wording</b>
                {data.usesDefaults && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500">Standard message</span>}
              </div>
              <textarea className={`${field} min-h-32 font-mono text-xs`} value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={3000} />
              <div className="flex flex-wrap gap-1">
                {data.variables.map((v) => (
                  <button
                    key={v.key}
                    type="button"
                    title={v.label}
                    onClick={() => setDraft(`${draft}{{${v.key}}}`)}
                    className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 hover:bg-indigo-50 hover:text-indigo-700"
                  >
                    {`{{${v.key}}}`}
                  </button>
                ))}
              </div>
              <WhatsAppFooterNote />
              <div className="flex flex-wrap gap-2 pt-1">
                <button className={btn.primary} disabled={busy !== "" || !dirty || !draft.trim()} onClick={save}>
                  {busy === "save" ? <Loader2 size={14} className="animate-spin" /> : null} Save message
                </button>
                {!data.usesDefaults && (
                  <button className={btn.secondary} disabled={busy !== ""} onClick={reset}>
                    <RotateCcw size={14} /> Use standard message
                  </button>
                )}
              </div>
            </div>
          ) : (
            <p className="flex items-center gap-2 text-[11px] text-slate-500">
              <ShieldCheck size={13} className="text-slate-400" /> The message is the same for every business and is managed by your LeadFlow admin.
            </p>
          )}
        </div>

        {/* Phone preview */}
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-[#EFEAE2] shadow-inner">
          <div className="flex items-center gap-2.5 bg-[#075E54] px-3.5 py-2.5 text-white">
            <div className="grid h-8 w-8 place-items-center rounded-full bg-white/20 text-xs font-bold">{(data.preview.sampleLead || "L").charAt(0)}</div>
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold">{data.preview.sampleLead}</div>
              <div className="text-[10px] text-white/70">Preview{data.preview.projectName ? ` · ${data.preview.projectName}` : ""}</div>
            </div>
          </div>
          <div className="p-3.5">
            <div className="ml-auto max-w-[94%] rounded-lg rounded-tr-none bg-[#D9FDD3] px-3 pb-1.5 pt-2.5 text-[12.5px] leading-relaxed text-slate-800 shadow-sm">
              <div className="whitespace-pre-line">
                <WhatsAppText text={data.preview.welcome} />
              </div>
              <div className="mt-2.5 whitespace-pre-line text-[11.5px] text-slate-500">
                <WhatsAppText text={data.preview.footer} />
              </div>
              <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-500">
                just now <CheckCheck size={13} className="text-sky-500" />
              </div>
            </div>
            <p className="mt-3 text-center text-[10px] text-slate-500">Sent automatically from your business number</p>
          </div>
        </div>
      </div>
    </section>
  );
}

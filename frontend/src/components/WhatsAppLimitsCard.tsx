"use client";

import { useCallback, useEffect, useState } from "react";
import { Gauge, Loader2 } from "lucide-react";
import { api } from "../lib/api";

type Row = { _id: string; name: string; isActive: boolean; limit: number | null; effective: number; sentToday: number; connected: boolean };
type Limits = { defaultLimit: number; min: number; max: number; businesses: Row[] };

/** Admin control for the daily WhatsApp message cap: one default for all businesses, plus optional per-business limits. */
export default function WhatsAppLimitsCard() {
  const [data, setData] = useState<Limits | null>(null);
  const [def, setDef] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const d: Limits = await api("/whatsapp/admin/limits");
      setData(d);
      setDef(String(d.defaultLimit));
      setDrafts(Object.fromEntries(d.businesses.map((b) => [b._id, b.limit == null ? "" : String(b.limit)])));
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "Could not load the limits" });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const flash = (ok: boolean, text: string) => {
    setMsg({ ok, text });
    window.setTimeout(() => setMsg(null), 3500);
  };

  const valid = (v: string) => {
    const n = Number(v);
    return Number.isInteger(n) && !!data && n >= data.min && n <= data.max;
  };

  async function saveDefault() {
    if (!valid(def)) return flash(false, `Enter a number from ${data?.min} to ${data?.max}`);
    setBusy("default");
    try {
      await api("/whatsapp/admin/limits", { method: "PUT", body: JSON.stringify({ defaultLimit: Number(def) }) });
      await load();
      flash(true, "Default limit saved for all businesses");
    } catch (e: any) {
      flash(false, e?.message || "Could not save");
    } finally {
      setBusy("");
    }
  }

  async function saveBusiness(b: Row) {
    const v = (drafts[b._id] ?? "").trim();
    if (v && !valid(v)) return flash(false, `Enter a number from ${data?.min} to ${data?.max}, or leave it blank`);
    setBusy(b._id);
    try {
      await api(`/whatsapp/admin/limits/${b._id}`, { method: "PUT", body: JSON.stringify({ limit: v ? Number(v) : null }) });
      await load();
      flash(true, v ? `${b.name}: limit set to ${v} a day` : `${b.name} now uses the default`);
    } catch (e: any) {
      flash(false, e?.message || "Could not save");
    } finally {
      setBusy("");
    }
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-center gap-2">
        <Gauge size={16} className="text-emerald-600" />
        <h2 className="font-semibold text-slate-900">WhatsApp daily limits</h2>
      </div>
      <p className="mt-1 text-[11px] text-slate-500">Most messages a business can send in a day, counting instant, manual and bulk messages. Keeps numbers safe from spam bans.</p>
      {msg && <div className={`mt-3 rounded-lg p-2 text-[11px] ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}
      {!data ? (
        <p className="mt-3 text-xs text-slate-400">{msg ? "" : "Loading…"}</p>
      ) : (
        <>
          <div className="mt-3 flex items-end gap-2">
            <label className="flex-1 text-[11px] font-medium text-slate-600">
              Default for all businesses
              <input
                type="number"
                min={data.min}
                max={data.max}
                value={def}
                onChange={(e) => setDef(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm tabular-nums outline-none focus:border-indigo-500"
              />
            </label>
            <button
              onClick={saveDefault}
              disabled={busy !== "" || def === String(data.defaultLimit)}
              className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {busy === "default" ? <Loader2 size={13} className="animate-spin" /> : "Save"}
            </button>
          </div>

          <div className="mt-4 text-[11px] font-medium text-slate-600">Per business <span className="font-normal text-slate-400">(blank = default)</span></div>
          <div className="mt-1.5 max-h-80 space-y-1.5 overflow-y-auto">
            {data.businesses.length === 0 && <p className="text-xs text-slate-400">No businesses yet.</p>}
            {data.businesses.map((b) => {
              const draft = drafts[b._id] ?? "";
              const changed = draft.trim() !== (b.limit == null ? "" : String(b.limit));
              const pct = Math.min(100, Math.round((b.sentToday / Math.max(1, b.effective)) * 100));
              return (
                <div key={b._id} className="rounded-lg bg-slate-50 px-3 py-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${b.connected ? "bg-emerald-500" : "bg-slate-300"}`} title={b.connected ? "WhatsApp linked" : "WhatsApp not linked"} />
                    <span className={`min-w-0 flex-1 truncate font-medium ${b.isActive ? "text-slate-800" : "text-slate-400"}`}>{b.name}</span>
                    <input
                      type="number"
                      min={data.min}
                      max={data.max}
                      placeholder={String(data.defaultLimit)}
                      value={draft}
                      onChange={(e) => setDrafts({ ...drafts, [b._id]: e.target.value })}
                      onKeyDown={(e) => e.key === "Enter" && changed && saveBusiness(b)}
                      className="w-20 rounded-md border border-slate-200 bg-white px-2 py-1 text-right tabular-nums outline-none focus:border-indigo-500"
                    />
                    <button
                      onClick={() => saveBusiness(b)}
                      disabled={busy !== "" || !changed}
                      className="w-12 rounded-md bg-white px-2 py-1 text-[11px] font-semibold text-indigo-700 ring-1 ring-slate-200 hover:bg-indigo-50 disabled:opacity-40"
                    >
                      {busy === b._id ? <Loader2 size={12} className="mx-auto animate-spin" /> : "Set"}
                    </button>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <div className="h-1 flex-1 overflow-hidden rounded-full bg-slate-200">
                      <div className={`h-full rounded-full ${pct >= 90 ? "bg-rose-500" : pct >= 60 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${pct}%` }} />
                    </div>
                    <span className="shrink-0 text-[10px] tabular-nums text-slate-500">
                      {b.sentToday} / {b.effective} today
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

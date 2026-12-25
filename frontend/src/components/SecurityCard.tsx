"use client";

import { useState } from "react";
import { Eye, EyeOff, KeyRound, Loader2, LogOut, ShieldCheck } from "lucide-react";
import { api } from "../lib/api";
import { getUser, logout, saveSession } from "../lib/auth";
import { field } from "./Modal";

function strength(pw: string) {
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  if (!pw) return { score: 0, label: "", color: "bg-slate-200" };
  if (score <= 2) return { score: 1, label: "Weak", color: "bg-rose-500" };
  if (score <= 3) return { score: 2, label: "Fair", color: "bg-amber-500" };
  if (score <= 4) return { score: 3, label: "Good", color: "bg-lime-500" };
  return { score: 4, label: "Strong", color: "bg-emerald-500" };
}

function PasswordInput({ value, onChange, autoComplete, show }: { value: string; onChange: (v: string) => void; autoComplete: string; show: boolean }) {
  return <input type={show ? "text" : "password"} autoComplete={autoComplete} value={value} onChange={(e) => onChange(e.target.value)} className={field} />;
}

/** Change password + sign out of every device. */
export default function SecurityCard() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const s = strength(next);
  const mismatch = Boolean(confirm) && next !== confirm;

  async function change() {
    setMsg(null);
    if (next !== confirm) return setMsg({ ok: false, text: "New passwords do not match" });
    if (next.length < 8) return setMsg({ ok: false, text: "Use at least 8 characters" });
    if (next === current) return setMsg({ ok: false, text: "Choose a password different from the current one" });
    setBusy(true);
    try {
      const r = await api("/auth/change-password", { method: "POST", body: JSON.stringify({ currentPassword: current, newPassword: next }) });
      const user = getUser();
      if (r.token && user) saveSession(r.token, user);
      setCurrent("");
      setNext("");
      setConfirm("");
      setMsg({ ok: true, text: r.message || "Password updated. Other devices were signed out." });
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "Could not change password" });
    } finally {
      setBusy(false);
    }
  }

  async function logoutAll() {
    if (!window.confirm("Sign out from every device, including this one?")) return;
    try {
      await api("/auth/logout-all", { method: "POST" });
    } catch {}
    logout();
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-emerald-50 text-emerald-600">
            <ShieldCheck size={19} />
          </div>
          <div>
            <h3 className="font-semibold text-slate-900">Password & security</h3>
            <p className="text-xs text-slate-500">Changing your password signs out your other devices.</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShow((v) => !v)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-50 hover:text-slate-700"
          aria-label={show ? "Hide passwords" : "Show passwords"}
        >
          {show ? <EyeOff size={14} /> : <Eye size={14} />} {show ? "Hide" : "Show"}
        </button>
      </div>

      <form
        className="mt-5 grid gap-4 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          void change();
        }}
      >
        <label className="text-xs font-semibold text-slate-700">
          Current password
          <PasswordInput value={current} onChange={setCurrent} autoComplete="current-password" show={show} />
        </label>
        <label className="text-xs font-semibold text-slate-700">
          New password
          <PasswordInput value={next} onChange={setNext} autoComplete="new-password" show={show} />
          {next && (
            <div className="mt-2">
              <div className="flex gap-1">
                {[1, 2, 3, 4].map((i) => (
                  <span key={i} className={`h-1 flex-1 rounded-full ${i <= s.score ? s.color : "bg-slate-200"}`} />
                ))}
              </div>
              <span className="mt-1 block text-[11px] font-medium text-slate-500">{s.label} password</span>
            </div>
          )}
        </label>
        <label className="text-xs font-semibold text-slate-700">
          Confirm new password
          <PasswordInput value={confirm} onChange={setConfirm} autoComplete="new-password" show={show} />
          {mismatch && <span className="mt-1 block text-[11px] font-medium text-rose-600">Passwords don&apos;t match</span>}
        </label>
        <p className="text-[11px] text-slate-400 sm:col-span-3">At least 8 characters. Mixing upper and lower case, numbers and symbols makes it stronger.</p>

        {msg && <div className={`rounded-xl p-3 text-xs sm:col-span-3 ${msg.ok ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}

        <div className="flex flex-col-reverse gap-2 sm:col-span-3 sm:flex-row sm:justify-between">
          <button type="button" onClick={logoutAll} className="inline-flex items-center justify-center gap-2 rounded-xl border border-rose-200 px-4 py-2.5 text-xs font-semibold text-rose-600 hover:bg-rose-50">
            <LogOut size={14} /> Sign out of all devices
          </button>
          <button type="submit" disabled={busy || !current || !next || !confirm || mismatch} className="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-50">
            {busy ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />} Update password
          </button>
        </div>
      </form>
    </section>
  );
}

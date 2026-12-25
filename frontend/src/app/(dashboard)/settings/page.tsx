"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import SecurityCard from "../../../components/SecurityCard";
import Topbar from "../../../components/Topbar";
import { api } from "../../../lib/api";
import { getUser, saveSession } from "../../../lib/auth";
import {
  AlertCircle,
  BadgeCheck,
  Briefcase,
  Building2,
  Camera,
  CheckCircle2,
  Clock,
  FolderKanban,
  Gauge,
  Loader2,
  Lock,
  Mail,
  Trash2,
  Upload,
  UserRound,
} from "lucide-react";

const MAX_PHOTO_SIZE = 1 * 1024 * 1024;
const ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp"];

const ROLE_LABEL: Record<string, string> = {
  ADMIN: "Administrator",
  MANAGER: "Manager",
  BUSINESS: "Business partner",
  SALES: "Sales executive",
};
const ROLE_STYLE: Record<string, string> = {
  ADMIN: "bg-indigo-50 text-indigo-700 ring-indigo-200",
  MANAGER: "bg-sky-50 text-sky-700 ring-sky-200",
  BUSINESS: "bg-amber-50 text-amber-700 ring-amber-200",
  SALES: "bg-emerald-50 text-emerald-700 ring-emerald-200",
};

function initials(name: string) {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || "")
      .join("") || "U"
  );
}

function formatDate(value?: string, withTime = false) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-IN", withTime ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" });
}

type Profile = {
  name: string;
  email: string;
  role: string;
  profilePhotoUrl?: string;
  dailyLeadLimit?: number;
  lastLoginAt?: string;
  createdAt?: string;
  business?: { name?: string } | string | null;
  businessProject?: { name?: string } | string | null;
  assignedProjects?: ({ name?: string } | string)[];
};

export default function SettingsPage() {
  const session = getUser();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [name, setName] = useState(session?.name || "");
  const [photoUrl, setPhotoUrl] = useState((session as any)?.profilePhotoUrl || "");
  const [photoFailed, setPhotoFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    api("/users/me")
      .then((data) => {
        setProfile(data.user);
        setName(data.user?.name || "");
        setPhotoUrl(data.user?.profilePhotoUrl || "");
        setPhotoFailed(false);
      })
      .catch((e) => setError(e?.message || "Unable to load profile"));
  }, []);

  const role = profile?.role || session?.role || "";
  const email = profile?.email || session?.email || "";
  const savedName = profile?.name ?? session?.name ?? "";
  const dirty = name.trim() !== savedName.trim();

  const flash = (ok: boolean, text: string) => {
    if (ok) {
      setMessage(text);
      setError("");
      window.setTimeout(() => setMessage(""), 3500);
    } else {
      setError(text);
      setMessage("");
    }
  };

  function updateSession(patch: Record<string, unknown>, token?: string) {
    const current = getUser();
    if (current) saveSession(token || localStorage.getItem("leadflow_token") || "", { ...current, ...patch } as any);
  }

  async function save() {
    if (!name.trim() || name.trim().length < 2) return flash(false, "Please enter your full name (at least 2 characters).");
    setSaving(true);
    try {
      const data = await api("/users/me", { method: "PATCH", body: JSON.stringify({ name: name.trim() }) });
      setProfile((p) => (p ? { ...p, name: data.user.name } : p));
      updateSession({ name: data.user.name }, data.token);
      flash(true, "Profile updated.");
    } catch (e: any) {
      flash(false, e?.message || "Unable to update profile");
    } finally {
      setSaving(false);
    }
  }

  function uploadToS3(uploadUrl: string, file: File) {
    return new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", uploadUrl);
      xhr.setRequestHeader("Content-Type", file.type);
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) setUploadProgress(Math.round((event.loaded / event.total) * 100));
      };
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error("Photo upload failed. Please try again.")));
      xhr.onerror = () => reject(new Error("Unable to upload the photo. Check your connection and try again."));
      xhr.send(file);
    });
  }

  async function uploadPhoto(file?: File) {
    if (!file) return;
    if (!ACCEPTED_TYPES.includes(file.type)) return flash(false, "Profile photo must be JPG, PNG or WEBP.");
    if (file.size > MAX_PHOTO_SIZE) return flash(false, "Profile photo must be smaller than 1 MB.");

    setUploading(true);
    setUploadProgress(0);
    try {
      const presign = await api("/users/me/profile-photo/upload-url", {
        method: "POST",
        body: JSON.stringify({ contentType: file.type, size: file.size }),
      });
      await uploadToS3(presign.uploadUrl, file);
      const saved = await api("/users/me/profile-photo", { method: "PATCH", body: JSON.stringify({ key: presign.key }) });
      const nextUrl = saved.user?.profilePhotoUrl || presign.url;
      setPhotoUrl(nextUrl);
      setPhotoFailed(false);
      updateSession({ profilePhotoUrl: nextUrl });
      flash(true, "Profile photo updated.");
    } catch (e: any) {
      flash(false, e?.message || "Unable to upload profile photo");
    } finally {
      setUploading(false);
    }
  }

  async function removePhoto() {
    if (!window.confirm("Remove your profile photo?")) return;
    setUploading(true);
    try {
      await api("/users/me/profile-photo", { method: "DELETE" });
      setPhotoUrl("");
      updateSession({ profilePhotoUrl: undefined });
      flash(true, "Profile photo removed.");
    } catch (e: any) {
      flash(false, e?.message || "Unable to remove profile photo");
    } finally {
      setUploading(false);
    }
  }

  const nameOf = (v: any) => (v && typeof v === "object" ? v.name : undefined);
  const details = useMemo(() => {
    const rows: { icon: any; label: string; value: string }[] = [];
    const business = nameOf(profile?.business);
    const project = nameOf(profile?.businessProject);
    const assigned = (profile?.assignedProjects || []).map(nameOf).filter(Boolean) as string[];
    if (business) rows.push({ icon: Building2, label: "Business", value: business });
    if (project) rows.push({ icon: FolderKanban, label: "Project", value: project });
    if (assigned.length) rows.push({ icon: FolderKanban, label: assigned.length === 1 ? "Assigned project" : "Assigned projects", value: assigned.join(", ") });
    if (role === "SALES" && typeof profile?.dailyLeadLimit === "number") rows.push({ icon: Gauge, label: "Daily lead limit", value: `${profile.dailyLeadLimit} leads` });
    rows.push({ icon: Clock, label: "Last sign-in", value: formatDate(profile?.lastLoginAt, true) });
    rows.push({ icon: BadgeCheck, label: "Member since", value: formatDate(profile?.createdAt) });
    return rows;
  }, [profile, role]);

  const showPhoto = Boolean(photoUrl) && !photoFailed;

  return (
    <div className="space-y-5">
      <Topbar title="Settings" subtitle="Manage your profile, photo and account security." />

      {/* Profile header */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="h-24 bg-linear-to-r from-indigo-600 via-violet-600 to-fuchsia-500 sm:h-28" />
        <div className="flex flex-col gap-4 px-5 pb-5 sm:flex-row sm:items-end sm:gap-5 sm:px-6">
          <div className="relative -mt-12 shrink-0 self-center sm:-mt-14 sm:self-auto">
            <div className="grid h-24 w-24 place-items-center overflow-hidden rounded-full border-4 border-white bg-indigo-100 text-2xl font-bold text-indigo-600 shadow-md sm:h-28 sm:w-28">
              {showPhoto ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={photoUrl} alt="Profile photo" className="h-full w-full object-cover" onError={() => setPhotoFailed(true)} />
              ) : (
                initials(name || savedName)
              )}
              {uploading && (
                <div className="absolute inset-1 grid place-items-center rounded-full bg-slate-900/60 text-xs font-bold text-white">
                  {uploadProgress ? `${uploadProgress}%` : <Loader2 size={18} className="animate-spin" />}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
              title="Change photo"
              aria-label="Change profile photo"
              className="absolute bottom-1 right-1 grid h-8 w-8 place-items-center rounded-full border-2 border-white bg-indigo-600 text-white shadow transition hover:bg-indigo-700 disabled:opacity-50"
            >
              <Camera size={14} />
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={(e) => {
                void uploadPhoto(e.target.files?.[0]);
                e.currentTarget.value = "";
              }}
            />
          </div>

          <div className="min-w-0 flex-1 text-center sm:text-left">
            <h2 className="truncate text-xl font-bold text-slate-900">{savedName || "Your profile"}</h2>
            <div className="mt-1 flex flex-wrap items-center justify-center gap-2 text-sm text-slate-500 sm:justify-start">
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <Mail size={14} className="shrink-0" />
                <span className="truncate">{email}</span>
              </span>
              {role && (
                <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ${ROLE_STYLE[role] || "bg-slate-50 text-slate-700 ring-slate-200"}`}>
                  <Briefcase size={11} /> {ROLE_LABEL[role] || role}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap justify-center gap-2 sm:justify-end">
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              <Upload size={14} /> {uploading ? "Uploading…" : showPhoto ? "Change photo" : "Upload photo"}
            </button>
            {photoUrl && (
              <button
                type="button"
                disabled={uploading}
                onClick={() => void removePhoto()}
                className="inline-flex items-center gap-2 rounded-xl border border-rose-200 bg-white px-3.5 py-2 text-xs font-semibold text-rose-600 transition hover:bg-rose-50 disabled:opacity-50"
              >
                <Trash2 size={14} /> Remove
              </button>
            )}
          </div>
        </div>
        <p className="border-t border-slate-100 px-5 py-2.5 text-center text-[11px] text-slate-400 sm:px-6 sm:text-left">
          JPG, PNG or WEBP · up to 1 MB · a square photo looks best.
        </p>
      </section>

      {(message || error) && (
        <div
          role="status"
          className={`flex items-center gap-2 rounded-xl p-3 text-xs font-semibold ${message ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}`}
        >
          {message ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />} {message || error}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          {/* Personal information */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
            <div className="flex items-center gap-3 border-b border-slate-100 pb-4">
              <div className="grid h-10 w-10 place-items-center rounded-xl bg-indigo-50 text-indigo-600">
                <UserRound size={19} />
              </div>
              <div>
                <h3 className="font-semibold text-slate-900">Personal information</h3>
                <p className="text-xs text-slate-500">Your name appears on leads, notes and WhatsApp messages you send.</p>
              </div>
            </div>

            <form
              className="mt-5 grid gap-4 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <label className="text-xs font-semibold text-slate-700 sm:col-span-2">
                Full name
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={80}
                  autoComplete="name"
                  className="mt-1.5 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-normal text-slate-800 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                />
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Email address
                <div className="relative mt-1.5">
                  <input
                    value={email}
                    readOnly
                    className="w-full cursor-not-allowed rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-3 pr-9 text-sm font-normal text-slate-500"
                  />
                  <Lock size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
                </div>
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Role
                <div className="relative mt-1.5">
                  <input
                    value={ROLE_LABEL[role] || role}
                    readOnly
                    className="w-full cursor-not-allowed rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-3 pr-9 text-sm font-normal text-slate-500"
                  />
                  <Lock size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
                </div>
              </label>
              <p className="text-[11px] text-slate-400 sm:col-span-2">Email and role are managed by your administrator.</p>

              <div className="flex flex-col-reverse gap-2 sm:col-span-2 sm:flex-row sm:justify-end">
                {dirty && (
                  <button
                    type="button"
                    onClick={() => setName(savedName)}
                    className="inline-flex items-center justify-center rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={saving || !dirty || !name.trim()}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-50"
                >
                  {saving ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} {saving ? "Saving…" : "Save changes"}
                </button>
              </div>
            </form>
          </section>

          <SecurityCard />
        </div>

        {/* Account summary */}
        <aside className="space-y-5">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
            <h3 className="font-semibold text-slate-900">Account</h3>
            <p className="text-xs text-slate-500">Details of your LeadFlow account.</p>
            <dl className="mt-4 divide-y divide-slate-100">
              {!profile && !error ? (
                <div className="space-y-3 py-2">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="h-9 animate-pulse rounded-lg bg-slate-100" />
                  ))}
                </div>
              ) : (
                details.map(({ icon: Icon, label, value }) => (
                  <div key={label} className="flex items-start gap-3 py-3">
                    <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-slate-50 text-slate-500">
                      <Icon size={15} />
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{label}</dt>
                      <dd className="break-words text-sm font-medium text-slate-800">{value}</dd>
                    </div>
                  </div>
                ))
              )}
            </dl>
          </section>
        </aside>
      </div>
    </div>
  );
}

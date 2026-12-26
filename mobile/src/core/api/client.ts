import * as SecureStore from "expo-secure-store";
import { API_URL, APP_VERSION } from "../config";

const REFRESH_KEY = "leadflow.refreshToken";
// Allow backend serverless invocations up to 60s (plus 5s network headroom).
const TIMEOUT_MS = 65_000;

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
  get isNetwork() {
    return this.status === 0;
  }
}

type Tokens = { token: string; refreshToken: string };

/** Access token lives only in memory; the refresh token in the Keychain / Keystore. */
let accessToken: string | null = null;
let accessExpiresAt = 0;
/** Access tokens last 15 minutes; renew slightly early so requests don't fail first. */
const ACCESS_TTL_MS = 14.5 * 60_000;
let refreshInFlight: Promise<boolean> | null = null;
let onSessionExpired: (() => void) | null = null;

export const tokenStore = {
  get access() {
    return accessToken;
  },
  /** False on app start and after the token ran out: renew before calling the API. */
  get isUsable() {
    return Boolean(accessToken) && Date.now() < accessExpiresAt;
  },
  async setTokens(t: Tokens) {
    accessToken = t.token;
    accessExpiresAt = Date.now() + ACCESS_TTL_MS;
    await SecureStore.setItemAsync(REFRESH_KEY, t.refreshToken, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK });
  },
  async getRefresh() {
    return SecureStore.getItemAsync(REFRESH_KEY);
  },
  async clear() {
    accessToken = null;
    await SecureStore.deleteItemAsync(REFRESH_KEY);
  },
  setAccess(token: string | null) {
    accessToken = token;
  },
};

export function setSessionExpiredHandler(fn: () => void) {
  onSessionExpired = fn;
}

async function rawFetch(path: string, init: RequestInit & { timeoutMs?: number } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? TIMEOUT_MS);
  try {
    return await fetch(`${API_URL}${path}`, { ...init, signal: controller.signal });
  } catch (e: any) {
    throw new ApiError(e?.name === "AbortError" ? "The server took too long to respond." : "No internet connection. Check your network and try again.", 0, "NETWORK");
  } finally {
    clearTimeout(timer);
  }
}

/** Exchange the stored refresh token for a new pair. Single-flight across concurrent requests. */
export function refreshSession(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const refreshToken = await tokenStore.getRefresh();
    if (!refreshToken) return false;
    try {
      const res = await rawFetch("/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-App-Version": APP_VERSION },
        body: JSON.stringify({ refreshToken, appVersion: APP_VERSION }),
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) await tokenStore.clear();
        return false;
      }
      const data = await res.json();
      await tokenStore.setTokens({ token: data.token, refreshToken: data.refreshToken });
      return true;
    } catch (e) {
      // Network error: keep the refresh token so we can retry when back online.
      if (e instanceof ApiError && e.isNetwork) throw e;
      return false;
    }
  })().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

/** Renew the session or throw. Signs out only when the server rejected the refresh token. */
async function requireSession() {
  if (await refreshSession()) return;
  if (await tokenStore.getRefresh()) throw new ApiError("Something went wrong on our side. Please try again.", 503, "REFRESH_FAILED");
  onSessionExpired?.();
  throw new ApiError("Your session has ended. Please sign in again.", 401, "SESSION_EXPIRED");
}

type Options = { method?: string; body?: unknown; query?: Record<string, string | number | boolean | undefined | null>; auth?: boolean; timeoutMs?: number };

/*
 * Safety limits for every request the app makes, so a bug can never flood the server:
 * identical GETs already on their way share one request, and the same request sent
 * more than 20 times in 10 seconds is stopped on the phone.
 */
const REPEAT_LIMIT = 20;
const REPEAT_WINDOW_MS = 10_000;
const recentRequests = new Map<string, number[]>();
const inflightGets = new Map<string, Promise<unknown>>();

function tooManyRepeats(key: string) {
  const now = Date.now();
  const times = (recentRequests.get(key) || []).filter((t) => now - t < REPEAT_WINDOW_MS);
  const blocked = times.length >= REPEAT_LIMIT;
  if (!blocked) times.push(now);
  recentRequests.set(key, times);
  if (recentRequests.size > 500) recentRequests.clear();
  return blocked;
}

/**
 * JSON API call with bearer auth, transparent token refresh (retry once on 401),
 * timeouts and readable errors.
 */
export function api<T = any>(path: string, opts: Options = {}): Promise<T> {
  const method = opts.method || (opts.body !== undefined ? "POST" : "GET");
  const key = `${method} ${path} ${JSON.stringify(opts.query ?? null)}`;
  const shared = method === "GET" ? inflightGets.get(key) : undefined;
  if (shared) return shared as Promise<T>;
  if (tooManyRepeats(key)) {
    if (__DEV__) console.warn(`[api] stopped repeated request: ${key}`);
    return Promise.reject(new ApiError("Too many requests. Please wait a moment.", 429, "REPEATED_REQUEST"));
  }
  const run = send<T>(path, opts);
  if (method === "GET") {
    inflightGets.set(key, run);
    const clear = () => {
      if (inflightGets.get(key) === run) inflightGets.delete(key);
    };
    run.then(clear, clear);
  }
  return run;
}

async function send<T>(path: string, opts: Options): Promise<T> {
  const qs = opts.query
    ? "?" +
      Object.entries(opts.query)
        .filter(([, v]) => v !== undefined && v !== null && v !== "")
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join("&")
    : "";
  const url = `${path}${qs === "?" ? "" : qs}`;

  const doRequest = () =>
    rawFetch(url, {
      method: opts.method || (opts.body ? "POST" : "GET"),
      timeoutMs: opts.timeoutMs,
      headers: {
        Accept: "application/json",
        "X-App-Version": APP_VERSION,
        ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(opts.auth !== false && accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });

  // Get a valid token first, so screens opening together share one refresh instead of each
  // failing with 401 and being sent twice. Calls with their own deadline (sign out) don't wait.
  if (opts.auth !== false && !opts.timeoutMs && !tokenStore.isUsable) await requireSession();

  const sentWith = accessToken;
  let res = await doRequest();
  if (res.status === 401 && opts.auth !== false) {
    // Another request may already have renewed the token meanwhile.
    if (accessToken === sentWith) await requireSession();
    res = await doRequest();
    if (res.status === 401) {
      onSessionExpired?.();
      throw new ApiError("Your session has ended. Please sign in again.", 401, "SESSION_EXPIRED");
    }
  }

  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    const fallback =
      res.status === 403
        ? "You don't have access to this."
        : res.status === 404
          ? "Not found."
          : res.status === 429
            ? "Too many requests. Please wait a moment."
            : res.status >= 500
              ? "Something went wrong on our side. Please try again."
              : `Request failed (${res.status})`;
    throw new ApiError(data?.message || fallback, res.status, data?.code);
  }
  return data as T;
}

export const get = <T = any>(path: string, query?: Options["query"]) => api<T>(path, { query });
export const post = <T = any>(path: string, body?: unknown) => api<T>(path, { method: "POST", body: body ?? {} });
export const patch = <T = any>(path: string, body?: unknown) => api<T>(path, { method: "PATCH", body: body ?? {} });
export const put = <T = any>(path: string, body?: unknown) => api<T>(path, { method: "PUT", body: body ?? {} });
export const del = <T = any>(path: string, body?: unknown) => api<T>(path, { method: "DELETE", body });

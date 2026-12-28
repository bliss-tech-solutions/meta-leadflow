import { useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import * as Device from "expo-device";
import { router } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { create } from "zustand";
import { api } from "../api/client";
import { EAS_PROJECT_ID } from "../config";
import { useAuth } from "../auth/store";
import { queryClient } from "../query";
import { SOUND_ONLY, showAlert } from "../realtime/alert";
import { IS_EXPO_GO, N } from "./module";

const PUSH_TOKEN_KEY = "leadflow.pushToken";
const PUSH_REGISTERED_AT_KEY = "leadflow.pushRegisteredAt";
/** Re-register at most this often when the app returns to the foreground. */
const REFRESH_EVERY_MS = 6 * 60 * 60 * 1000;
/** Retry delays after a failed registration (slow / cold-starting API, flaky network). */
const RETRY_DELAYS_MS = [10_000, 30_000, 90_000];

/** The phone's own (FCM / APNs) token last seen, and the registration using it. */
let lastDeviceToken: string | null = null;
let registering: Promise<unknown> | null = null;

export { IS_EXPO_GO };

/**
 * Whether this phone can receive push, so the home screen can say so instead of
 * failing silently. "unknown" until the first attempt (or where push isn't available).
 */
type PushStatus = { status: "unknown" | "ok" | "denied" | "error"; error?: string };
export const usePushStatus = create<PushStatus>(() => ({ status: "unknown" }));

/**
 * While the app is open the alert is shown as an in-app banner with sound (see
 * realtime/alert.ts). The system copy is therefore silent and only kept in the list.
 */
N?.setNotificationHandler({
  handleNotification: async (n) => {
    const soundOnly = n.request.content.data?.type === SOUND_ONLY;
    return {
      shouldShowBanner: false,
      shouldShowList: !soundOnly,
      shouldPlaySound: soundOnly,
      shouldSetBadge: !soundOnly,
    };
  },
});

/** Android channels must exist before requesting a token (Android 13+). */
async function ensureChannels() {
  if (!N || Platform.OS !== "android") return;
  await N.setNotificationChannelAsync("leads", {
    name: "New leads & assignments",
    importance: N.AndroidImportance.MAX,
    vibrationPattern: [0, 250, 150, 250],
    lightColor: "#4F46E5",
    sound: "default",
  });
  await N.setNotificationChannelAsync("reminders", {
    name: "Follow-up reminders",
    importance: N.AndroidImportance.HIGH,
    vibrationPattern: [0, 200, 100, 200],
    sound: "default",
  });
  await N.setNotificationChannelAsync("system", {
    name: "Account & WhatsApp updates",
    importance: N.AndroidImportance.DEFAULT,
  });
}

export async function getStoredPushToken() {
  return SecureStore.getItemAsync(PUSH_TOKEN_KEY);
}

/**
 * Ask permission (once), get the Expo push token and register it for the signed-in
 * user. The server decides which app the token belongs to from the session.
 */
/** One registration at a time: callers arriving meanwhile share it. */
export function registerForPush() {
  if (!registering) {
    registering = register()
      .then((st) => {
        usePushStatus.setState(st === "granted" ? { status: "ok" } : st === "denied" ? { status: "denied" } : { status: "unknown" });
        return st;
      })
      .finally(() => (registering = null));
  }
  return registering as ReturnType<typeof register>;
}

async function register(): Promise<"granted" | "denied" | "unavailable"> {
  if (!N || !Device.isDevice) return "unavailable";
  await ensureChannels();
  const existing = await N.getPermissionsAsync();
  let status = existing.status;
  if (status !== "granted") {
    const req = await N.requestPermissionsAsync({ ios: { allowAlert: true, allowBadge: true, allowSound: true } });
    status = req.status;
  }
  if (status !== "granted") return "denied";
  if (!EAS_PROJECT_ID) throw new Error("This build has no EAS project id, so it cannot receive push notifications.");

  let token: string;
  try {
    const devicePushToken = await N.getDevicePushTokenAsync();
    lastDeviceToken = String(devicePushToken.data);
    token = (await N.getExpoPushTokenAsync({ projectId: EAS_PROJECT_ID, devicePushToken })).data;
  } catch (e: any) {
    // Typical on Android when Firebase (google-services.json) is not configured for this app package.
    throw new Error(`Could not get a push token from this phone: ${e?.message || "unknown error"}`);
  }
  try {
    await api("/notifications/push-token", {
      method: "POST",
      body: { token, platform: Platform.OS === "ios" ? "ios" : "android", deviceName: Device.deviceName || Device.modelName || undefined },
    });
  } catch (e: any) {
    throw new Error(`Could not register this phone with the server: ${e?.message || "network error"}`);
  }
  await SecureStore.setItemAsync(PUSH_TOKEN_KEY, token);
  await SecureStore.setItemAsync(PUSH_REGISTERED_AT_KEY, String(Date.now()));
  return "granted";
}

/** Register with retries; never throws. Used automatically after sign-in and on app resume. */
let retrying: Promise<void> | null = null;

/** At most one retry loop runs, however many events ask for one. */
function registerWithRetry(isCancelled: () => boolean) {
  if (!retrying) retrying = retryLoop(isCancelled).finally(() => (retrying = null));
  return retrying;
}

async function retryLoop(isCancelled: () => boolean) {
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    if (isCancelled()) return;
    try {
      await registerForPush();
      return;
    } catch (e: any) {
      if (__DEV__) console.warn("[push] registration failed", e?.message);
      if (attempt === RETRY_DELAYS_MS.length) {
        usePushStatus.setState({ status: "error", error: e?.message });
        return;
      }
      await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
    }
  }
}

async function registrationIsStale() {
  const at = Number((await SecureStore.getItemAsync(PUSH_REGISTERED_AT_KEY)) || 0);
  return !at || Date.now() - at > REFRESH_EVERY_MS;
}

function openFromNotification(data: any) {
  const path = typeof data?.path === "string" && data.path.startsWith("/") ? data.path : "/notifications";
  // Only allow in-app paths we expect (no arbitrary deep links from payloads).
  if (!/^\/(leads(\/[a-f0-9]{24})?|notifications|whatsapp|followups|platform)$/.test(path)) {
    router.push("/notifications");
    return;
  }
  router.push(path as any);
}

/**
 * Registers the device after sign-in and routes taps on notifications.
 * Mounted once in each app's root layout. A no-op in Expo Go.
 */
export function usePushNotifications() {
  const status = useAuth((s) => s.status);
  const handledInitial = useRef(false);
  // IS_EXPO_GO is constant for the lifetime of the app, so hook order never changes.
  const lastResponse = N ? N.useLastNotificationResponse() : null;

  // Register after sign-in (with retries), again when the app comes back to the
  // foreground if the last registration is old, and whenever the OS rotates the token.
  useEffect(() => {
    if (!N || status !== "signedIn") return;
    let cancelled = false;
    const isCancelled = () => cancelled;
    void registerWithRetry(isCancelled);
    // Back in the app: register again if the last attempt failed, if notifications were
    // just switched on in the phone settings, or if the registration is old.
    const appState = AppState.addEventListener("change", async (next) => {
      if (next !== "active") return;
      const { status: push } = usePushStatus.getState();
      const switchedOn = push === "denied" && (await N!.getPermissionsAsync()).status === "granted";
      if (switchedOn || push === "error" || (push === "ok" && (await registrationIsStale()))) void registerWithRetry(isCancelled);
    });
    // Android fires this on every token request, including our own, even when the token is
    // unchanged. Registering on each event would loop forever, so only react to a new token.
    const tokenChanged = N.addPushTokenListener(async (t) => {
      await registering?.catch(() => undefined);
      if (!cancelled && String(t.data) !== lastDeviceToken) void registerWithRetry(isCancelled);
    });
    return () => {
      cancelled = true;
      usePushStatus.setState({ status: "unknown" });
      appState.remove();
      tokenChanged.remove();
    };
  }, [status]);

  // Cold start from a notification tap.
  useEffect(() => {
    if (status !== "signedIn" || handledInitial.current || !lastResponse) return;
    handledInitial.current = true;
    openFromNotification(lastResponse.notification.request.content.data);
  }, [status, lastResponse]);

  useEffect(() => {
    if (!N) return;
    const received = N.addNotificationReceivedListener((n) => {
      const c = n.request.content;
      const d: any = c.data || {};
      if (d.type === SOUND_ONLY) return;
      [["notifications"], ["leads"], ["stats"], ["my-day"], ["board"]].forEach((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      );
      // Every test push must show, so it is keyed by its own id instead of the lead.
      showAlert({ type: d.type, entityId: d.type === "TEST" ? n.request.identifier : d.entityId, title: c.title || "LeadFlow", body: c.body || "", onPress: () => openFromNotification(d) });
    });
    const tapped = N.addNotificationResponseReceivedListener((r) => {
      if (useAuth.getState().status === "signedIn") openFromNotification(r.notification.request.content.data);
    });
    return () => {
      received.remove();
      tapped.remove();
    };
  }, []);
}

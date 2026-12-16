import { useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { isRunningInExpoGo } from "expo";
import * as Device from "expo-device";
import { router } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { api } from "../api/client";
import { EAS_PROJECT_ID } from "../config";
import { useAuth } from "../auth/store";
import { queryClient } from "../query";
import { toast } from "../ui/toast";
import { alertKey, firstSighting } from "../realtime/dedupe";

type NotificationsModule = typeof import("expo-notifications");

const PUSH_TOKEN_KEY = "leadflow.pushToken";
const PUSH_REGISTERED_AT_KEY = "leadflow.pushRegisteredAt";
/** Re-register at most this often when the app returns to the foreground. */
const REFRESH_EVERY_MS = 6 * 60 * 60 * 1000;
/** Retry delays after a failed registration (slow / cold-starting API, flaky network). */
const RETRY_DELAYS_MS = [10_000, 30_000, 90_000];

/**
 * Expo Go (Android) removed remote push in SDK 53 and logs errors when
 * expo-notifications is even imported. So in Expo Go the module is never loaded:
 * the app still works fully, live updates arrive over the socket and show as toasts.
 * Push needs a development build or a store build.
 */
export const IS_EXPO_GO = isRunningInExpoGo();

// eslint-disable-next-line @typescript-eslint/no-require-imports
const N: NotificationsModule | null = IS_EXPO_GO ? null : (require("expo-notifications") as NotificationsModule);

/** While the app is open, show the server push as an in-app toast instead of a system banner. */
N?.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: false,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: true,
  }),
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
export async function registerForPush(): Promise<"granted" | "denied" | "unavailable"> {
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
    token = (await N.getExpoPushTokenAsync({ projectId: EAS_PROJECT_ID })).data;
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
async function registerWithRetry(isCancelled: () => boolean) {
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    if (isCancelled()) return;
    try {
      await registerForPush();
      return;
    } catch (e: any) {
      if (__DEV__) console.warn("[push] registration failed", e?.message);
      if (attempt === RETRY_DELAYS_MS.length) return;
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
    const appState = AppState.addEventListener("change", async (next) => {
      if (next === "active" && (await registrationIsStale())) void registerWithRetry(isCancelled);
    });
    const tokenChanged = N.addPushTokenListener(() => void registerWithRetry(isCancelled));
    return () => {
      cancelled = true;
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
      [["notifications"], ["leads"], ["stats"], ["my-day"], ["board"]].forEach((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      );
      const d: any = c.data || {};
      if (!firstSighting(alertKey(d.type, d.entityId))) return;
      toast.info(c.title || "LeadFlow", c.body || "", () => openFromNotification(c.data));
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

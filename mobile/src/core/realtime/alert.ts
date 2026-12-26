import { AppState } from "react-native";
import * as Haptics from "expo-haptics";
import { N } from "../push/module";
import { toast } from "../ui/toast";
import { alertKey, firstSighting } from "./dedupe";

/** Marks the local notification that only carries the alert sound (see push.ts handler). */
export const SOUND_ONLY = "IN_APP_SOUND";

/**
 * Play the phone's notification sound while the app is open. The notification handler
 * shows neither a banner nor a list entry for it, so only the sound is noticeable.
 */
function playAlertSound(title: string, body: string) {
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
  // In the background the server push makes the sound itself.
  if (!N || AppState.currentState !== "active") return;
  N.scheduleNotificationAsync({
    content: { title, body, sound: "default", data: { type: SOUND_ONLY } },
    trigger: { channelId: "leads" },
  }).catch(() => undefined);
}

/**
 * In-app alert (banner + sound), same as the website. The same event can arrive by
 * push, socket and polling: only the first one is shown.
 */
export function showAlert(a: { type?: string; entityId?: string; title: string; body?: string; onPress?: () => void }) {
  if (!firstSighting(alertKey(a.type, a.entityId))) return;
  toast.info(a.title, a.body || "", a.onPress);
  playAlertSound(a.title, a.body || "");
}

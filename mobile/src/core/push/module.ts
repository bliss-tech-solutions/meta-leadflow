import { isRunningInExpoGo } from "expo";

type NotificationsModule = typeof import("expo-notifications");

/**
 * Expo Go (Android) removed remote push in SDK 53 and logs errors when
 * expo-notifications is even imported. So in Expo Go the module is never loaded:
 * the app still works fully, live updates arrive over the socket and show as toasts.
 * Push needs a development build or a store build.
 */
export const IS_EXPO_GO = isRunningInExpoGo();

// eslint-disable-next-line @typescript-eslint/no-require-imports
export const N: NotificationsModule | null = IS_EXPO_GO ? null : (require("expo-notifications") as NotificationsModule);

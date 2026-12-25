/// <reference types="node" />
import fs from "fs";
import path from "path";
import type { ConfigContext, ExpoConfig } from "expo/config";

/**
 * One codebase, two store apps.
 *   APP_VARIANT=partner  → "LeadFlow Partner" (Business owners & Sales staff)
 *   APP_VARIANT=admin    → "LeadFlow Admin"   (Admins & Managers)
 *
 * The expo-router `root` points at the variant's own route tree, so Metro only
 * bundles that app's screens — admin screens never ship inside the Partner app.
 */
type Variant = "admin" | "partner";
const VARIANT: Variant = process.env.APP_VARIANT === "admin" ? "admin" : "partner";

/**
 * Defaults so a plain local run (`expo start`, `expo run:android`, `eas build --local`)
 * talks to the production API and has the EAS project ids needed for push + updates.
 * Override with EXPO_PUBLIC_API_URL / EAS_PROJECT_ID_* (e.g. http://10.0.2.2:4000/api for a local backend).
 */
const DEFAULT_API_URL = "https://meta-leadflow.onrender.com/api";
const DEFAULT_PROJECT_IDS = {
  partner: "81d74915-3475-42db-b513-006dd63beefa", // @theblisssolution/leadflow-partner
  admin: "6feff246-3a6e-45b1-b875-6de712261ea3", // @theblisssolution/leadflow-admin
};

const VARIANTS: Record<Variant, { name: string; slug: string; scheme: string; bundleId: string; projectId?: string; color: string }> = {
  partner: {
    name: "LeadFlow Partner",
    slug: "leadflow-partner",
    scheme: "leadflow",
    bundleId: "com.leadflow.partner",
    projectId: process.env.EAS_PROJECT_ID_PARTNER || DEFAULT_PROJECT_IDS.partner,
    color: "#4F46E5",
  },
  admin: {
    name: "LeadFlow Admin",
    slug: "leadflow-admin",
    scheme: "leadflow-admin",
    bundleId: "com.leadflow.admin",
    projectId: process.env.EAS_PROJECT_ID_ADMIN || DEFAULT_PROJECT_IDS.admin,
    color: "#0F172A",
  },
};

const v = VARIANTS[VARIANT];

/**
 * Firebase config — REQUIRED for Android push (FCM). Without it the phone cannot get a
 * push token. Each app package (com.leadflow.partner / com.leadflow.admin) must be
 * registered in Firebase. Lookup order:
 *   1. GOOGLE_SERVICES_JSON_<VARIANT> / GOOGLE_SERVICES_JSON (EAS "file" env variable path)
 *   2. ./google-services.<variant>.json
 *   3. ./google-services.json (one Firebase project containing both Android apps)
 */
function googleServicesFile(): string | undefined {
  const fromEnv = process.env[`GOOGLE_SERVICES_JSON_${VARIANT.toUpperCase()}`] || process.env.GOOGLE_SERVICES_JSON;
  if (fromEnv) return fromEnv;
  for (const file of [`./google-services.${VARIANT}.json`, "./google-services.json"]) {
    if (fs.existsSync(path.join(__dirname, file))) return file;
  }
  return undefined;
}

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: v.name,
  slug: v.slug,
  owner: "theblisssolution",
  scheme: v.scheme,
  version: "1.0.1",
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "automatic",
  ios: {
    bundleIdentifier: v.bundleId,
    supportsTablet: true,
    infoPlist: {
      NSFaceIDUsageDescription: "Use Face ID to unlock LeadFlow quickly and securely.",
      NSPhotoLibraryUsageDescription: "Choose a profile photo or project documents to upload.",
      NSCameraUsageDescription: "Take a profile photo or photograph a document to upload.",
      ITSAppUsesNonExemptEncryption: false,
    },
    entitlements: { "com.apple.developer.usernotifications.time-sensitive": true },
  },
  android: {
    package: v.bundleId,
    googleServicesFile: googleServicesFile(),
    adaptiveIcon: {
      backgroundColor: "#EEF2FF",
      foregroundImage: "./assets/android-icon-foreground.png",
      backgroundImage: "./assets/android-icon-background.png",
      monochromeImage: "./assets/android-icon-monochrome.png",
    },
    permissions: ["android.permission.USE_BIOMETRIC", "android.permission.POST_NOTIFICATIONS"],
    blockedPermissions: ["android.permission.RECORD_AUDIO"],
    predictiveBackGestureEnabled: false,
    softwareKeyboardLayoutMode: "resize",
  },
  web: { bundler: "metro", favicon: "./assets/favicon.png" },
  plugins: [
    ["expo-router", { root: `src/apps/${VARIANT}` }],
    "expo-secure-store",
    "expo-font",
    "expo-image",
    "expo-sharing",
    "expo-web-browser",
    "expo-status-bar",
    ["expo-local-authentication", { faceIDPermission: "Use Face ID to unlock LeadFlow quickly and securely." }],
    ["expo-notifications", { icon: "./assets/notification-icon.png", color: v.color, defaultChannel: "leads" }],
    ["expo-image-picker", { photosPermission: "Choose a profile photo or project documents to upload." }],
    [
      "expo-splash-screen",
      {
        // App icon + TBS logo. Light theme uses the black "tbs-dark" wordmark; dark theme the white one.
        image: "./assets/splash-icon.png",
        imageWidth: 240,
        resizeMode: "contain",
        backgroundColor: "#FFFFFF",
        dark: { image: "./assets/splash-icon-dark.png", backgroundColor: "#0B1120" },
      },
    ],
  ],
  // Typed routes are generated per variant; shared screens link to both apps, so keep them off.
  experiments: { typedRoutes: false },
  extra: {
    variant: VARIANT,
    apiUrl: process.env.EXPO_PUBLIC_API_URL || DEFAULT_API_URL,
    eas: v.projectId ? { projectId: v.projectId } : undefined,
  },
  updates: v.projectId
    ? {
        url: `https://u.expo.dev/${v.projectId}`,
        enabled: true,
        checkAutomatically: "ON_LOAD",
        fallbackToCacheTimeout: 0,
      }
    : undefined,
  runtimeVersion: { policy: "appVersion" },
});

export type User = {
  id: string;
  name: string;
  email: string;
  role: "ADMIN" | "MANAGER" | "SALES" | "BUSINESS";
  profilePhotoUrl?: string;
  business?: string | { _id: string; name: string; contactNo?: string; leadLimit?: number; leadLimitType?: string; detail?: string };
  assignedProjects?: Array<string | { _id: string; name: string; stage?: string; location?: string; reraNumber?: string }>;
  businessProject?: string | { _id: string; name: string; stage?: string; developerGroup?: string; reraNumber?: string };
};

export const SESSION_EVENT = "leadflow:session";

export function saveSession(token: string, user: User) {
  localStorage.setItem("leadflow_token", token);
  localStorage.setItem("leadflow_user", JSON.stringify(user));
  // Let the sidebar / top bar pick up a new name or photo immediately.
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SESSION_EVENT));
}

export function getUser(): User | null {
  try {
    const v = localStorage.getItem("leadflow_user");
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
}

export function logout() {
  if (typeof window === "undefined") return;

  localStorage.removeItem("leadflow_token");
  localStorage.removeItem("leadflow_user");

  // Let realtime clients close their socket before navigation.
  window.dispatchEvent(new Event("leadflow:logout"));

  if (window.location.pathname !== "/login") {
    window.location.replace("/login");
  }
}

export function isAuthError(error: unknown) {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "AUTH_EXPIRED",
  );
}

import { useEffect } from "react";
import { AppState } from "react-native";
import { router } from "expo-router";
import { io, type Socket } from "socket.io-client";
import { SOCKET_URL } from "../config";
import { refreshSession, tokenStore } from "../api/client";
import { queryClient } from "../query";
import { useAuth } from "../auth/store";
import { toast } from "../ui/toast";

let socket: Socket | null = null;

export function getSocket() {
  return socket;
}

/** Which cached queries each realtime event makes stale. */
const INVALIDATE: Record<string, string[][]> = {
  new_lead: [["leads"], ["board"], ["my-day"], ["stats"]],
  lead_updated: [["leads"], ["lead"], ["board"], ["my-day"], ["stats"]],
  leads_assigned: [["leads"], ["board"], ["my-day"], ["stats"]],
  call_logged: [["lead"], ["my-day"]],
  followup_updated: [["lead"], ["followups"], ["calendar"], ["my-day"]],
  followup_reminder: [["followups"], ["my-day"]],
  whatsapp_message: [["wa-messages"], ["wa-outbox"], ["wa-status"]],
  whatsapp_status: [["wa-status"]],
  notification: [["notifications"]],
};

function syncLiveQueries() {
  [["leads"], ["board"], ["my-day"], ["stats"], ["notifications"]].forEach((queryKey) =>
    queryClient.invalidateQueries({ queryKey }),
  );
}

/**
 * Keep one authenticated Socket.IO connection while signed in and the app is in
 * the foreground; translate server events into cache invalidation + in-app toasts.
 */
export function useRealtime() {
  const status = useAuth((s) => s.status);
  const userId = useAuth((s) => s.user?.id);

  useEffect(() => {
    if (status !== "signedIn") return;

    const s = io(SOCKET_URL, {
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5_000,
      timeout: 60_000,
      auth: (cb) => cb({ token: tokenStore.access }),
    });
    socket = s;

    s.on("connect", () => {
      syncLiveQueries();
    });

    s.on("connect_error", async (err) => {
      // Access tokens are short-lived: refresh and let socket.io retry with the new one.
      if (/auth/i.test(err.message)) {
        const ok = await refreshSession().catch(() => false);
        if (!ok) useAuth.getState().logout({ remote: false });
      }
    });

    for (const [event, keys] of Object.entries(INVALIDATE)) {
      s.on(event, () => keys.forEach((queryKey) => queryClient.invalidateQueries({ queryKey })));
    }
    // Every notification-producing event also refreshes the bell.
    ["new_lead", "followup_reminder", "notification", "leads_assigned"].forEach((e) =>
      s.on(e, () => queryClient.invalidateQueries({ queryKey: ["notifications"] })),
    );

    s.on("new_lead", (p: any) => {
      const lead = p?.lead;
      if (!lead?._id) return;
      toast.info(
        "New lead received",
        `${lead.name || "Lead"}${lead.phone ? ` · ${lead.phone}` : ""}`,
        () => router.push(`/leads/${lead._id}`),
      );
    });
    s.on("leads_assigned", (p: any) => {
      const count = Number(p?.count || 0);
      if (count > 0) {
        toast.info("Leads assigned", `${count} lead${count === 1 ? " was" : "s were"} assigned.`);
      }
    });
    s.on("whatsapp_message", (p: any) => {
      if (p?.status === "FAILED") toast.error("WhatsApp message failed", p?.error || "Open the lead for details");
    });
    s.on("user_status_changed", (p: any) => {
      if (p?.userId === userId && p?.isActive === false) useAuth.getState().logout({ remote: false });
    });

    const sub = AppState.addEventListener("change", (st) => {
      if (st === "active") {
        if (!s.connected) s.connect();
        syncLiveQueries();
      }
      if (st === "background") s.disconnect();
    });

    return () => {
      sub.remove();
      s.removeAllListeners();
      s.disconnect();
      socket = null;
    };
  }, [status, userId]);
}

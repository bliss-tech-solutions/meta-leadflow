import { useEffect } from "react";
import { AppState } from "react-native";
import { router } from "expo-router";
import { io, type Socket } from "socket.io-client";
import { SOCKET_URL } from "../config";
import { get, refreshSession, tokenStore } from "../api/client";
import { queryClient } from "../query";
import { useAuth } from "../auth/store";
import { toast } from "../ui/toast";
import { alertKey, firstSighting } from "./dedupe";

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

/** Notification types worth an in-app toast when they arrive by polling. */
const LEAD_ALERT_TYPES = new Set(["NEW_LEAD", "LEAD_ASSIGNED", "LEAD_RELEASED", "HELD_LEAD_RELEASED", "FOLLOWUP_REMINDER", "FOLLOWUP_DUE_SOON", "WHATSAPP_QUICK_REPLY"]);
const POLL_MS = 20_000;

type PolledNotification = { _id: string; type: string; title: string; message?: string; entityType?: string; entityId?: string; createdAt: string };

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
      // Serverless hosts (Vercel) can't keep sockets open; back off so failed retries don't drain the battery.
      reconnectionDelayMax: 30_000,
      timeout: 60_000,
      auth: (cb) => cb({ token: tokenStore.access }),
    });
    socket = s;

    s.on("connect", () => {
      syncLiveQueries();
    });

    /*
     * Polling fallback: when the socket is down (always the case on a serverless backend),
     * check the notification feed every 20s while the app is open. New lead/assignment
     * notifications refresh the lists and show a toast, exactly like the socket events.
     */
    let lastSeenId: string | null = null;
    let polling = false;
    const poll = async () => {
      if (polling || s.connected || AppState.currentState !== "active") return;
      polling = true;
      try {
        const res = await get<{ notifications: PolledNotification[] }>("/notifications", { limit: 10 });
        const list = res?.notifications || [];
        if (lastSeenId === null) {
          // First poll only sets the baseline: don't replay old notifications.
          lastSeenId = list[0]?._id || "";
          return;
        }
        const fresh = list.filter((n) => n._id > (lastSeenId as string));
        if (!fresh.length) return;
        lastSeenId = fresh[0]._id;
        syncLiveQueries();
        queryClient.invalidateQueries({ queryKey: ["followups"] });
        // Oldest first, at most 3 toasts per poll.
        for (const n of fresh.reverse().slice(-3)) {
          if (!LEAD_ALERT_TYPES.has(n.type) || !firstSighting(alertKey(n.type, n.entityId))) continue;
          const leadId = n.entityType === "Lead" && /^[a-f0-9]{24}$/.test(n.entityId || "") ? n.entityId : null;
          toast.info(n.title || "LeadFlow", n.message || "", () => router.push(leadId ? `/leads/${leadId}` : "/notifications"));
        }
      } catch {
        // Offline or server cold start: try again next tick.
      } finally {
        polling = false;
      }
    };
    const timer = setInterval(poll, POLL_MS);
    poll();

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
      if (!lead?._id || !firstSighting(alertKey("NEW_LEAD", lead._id))) return;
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
        poll();
      }
      if (st === "background") s.disconnect();
    });

    return () => {
      sub.remove();
      clearInterval(timer);
      s.removeAllListeners();
      s.disconnect();
      socket = null;
    };
  }, [status, userId]);
}

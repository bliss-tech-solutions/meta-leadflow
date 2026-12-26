import { useEffect } from "react";
import { AppState } from "react-native";
import { router } from "expo-router";
import { io, type Socket } from "socket.io-client";
import { SOCKET_URL } from "../config";
import { get, refreshSession, tokenStore } from "../api/client";
import { queryClient } from "../query";
import { useAuth } from "../auth/store";
import { toast } from "../ui/toast";
import { formatDateTime } from "../lib/leadMeta";
import { showAlert } from "./alert";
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

const FOLLOWUP_TITLES: Record<string, string> = {
  FOLLOWUP_CREATED: "Follow-up scheduled",
  FOLLOWUP_COMPLETED: "Follow-up completed",
  FOLLOWUP_CANCELLED: "Follow-up cancelled",
  FOLLOWUP_RESCHEDULED: "Follow-up rescheduled",
};

/** Notification types worth an in-app toast when they arrive by polling. */
const LEAD_ALERT_TYPES = new Set(["NEW_LEAD", "LEAD_ASSIGNED", "LEAD_RELEASED", "HELD_LEAD_RELEASED", "FOLLOWUP_REMINDER", "WHATSAPP_QUICK_REPLY", "MENTION", "UNASSIGNED_LEADS"]);
const POLL_MS = 20_000;

type PolledNotification = { _id: string; type: string; title: string; message?: string; entityType?: string; entityId?: string; createdAt: string };

/** Reload live data. `onlyOld` leaves out what is loading now or was loaded in the last 10s. */
function syncLiveQueries({ onlyOld = false } = {}) {
  [["leads"], ["board"], ["my-day"], ["stats"], ["notifications"]].forEach((queryKey) =>
    queryClient.invalidateQueries({
      queryKey,
      predicate: ({ state }) => !onlyOld || (state.fetchStatus !== "fetching" && Date.now() - state.dataUpdatedAt > 10_000),
    }),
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
      auth: async (cb) => {
        const connection = s.io.engine;
        if (!tokenStore.isUsable) await refreshSession().catch(() => false);
        // The connection was replaced while waiting: the new one logs in by itself.
        if (s.io.engine !== connection) return;
        cb({ token: tokenStore.access });
      },
    });
    socket = s;

    // Opening the app already loads the visible screen, so the first connection only
    // reloads older data. After a dropped connection everything is reloaded.
    let justOpened = true;
    let authRetried = false;
    s.on("connect", () => {
      syncLiveQueries({ onlyOld: justOpened });
      justOpened = false;
      authRetried = false;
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
          if (!LEAD_ALERT_TYPES.has(n.type)) continue;
          const leadId = n.entityType === "Lead" && /^[a-f0-9]{24}$/.test(n.entityId || "") ? n.entityId : null;
          showAlert({ type: n.type, entityId: n.entityId, title: n.title || "LeadFlow", body: n.message, onPress: () => router.push(leadId ? `/leads/${leadId}` : "/notifications") });
        }
      } catch {
        // Offline or server cold start: try again next tick.
      } finally {
        polling = false;
      }
    };
    const timer = setInterval(poll, POLL_MS);

    s.on("connect_error", async (err) => {
      // Access tokens are short-lived. Socket.io does not retry a rejected login by itself,
      // so renew the token and connect again (once, until a connection succeeds).
      if (!/auth/i.test(err.message) || authRetried) return;
      authRetried = true;
      const ok = await refreshSession().catch(() => false);
      if (socket !== s) return;
      if (ok) {
        if (AppState.currentState === "active") s.connect();
      } else if (!(await tokenStore.getRefresh())) useAuth.getState().logout({ remote: false });
    });

    for (const [event, keys] of Object.entries(INVALIDATE)) {
      s.on(event, () => keys.forEach((queryKey) => queryClient.invalidateQueries({ queryKey })));
    }
    // Every notification-producing event also refreshes the bell.
    ["new_lead", "leads_assigned", "call_logged", "followup_updated", "followup_reminder", "unassigned_leads", "whatsapp_status"].forEach((e) =>
      s.on(e, () => queryClient.invalidateQueries({ queryKey: ["notifications"] })),
    );

    // Alerts: the same events (and sound) as the website.
    const openLead = (id?: string) => (id ? () => router.push(`/leads/${id}`) : undefined);

    s.on("new_lead", (p: any) => {
      const lead = p?.lead;
      if (!lead?._id) return;
      showAlert({ type: "NEW_LEAD", entityId: lead._id, title: "New lead received", body: `${lead.name || "Lead"}${lead.phone ? ` · ${lead.phone}` : ""}`, onPress: openLead(lead._id) });
    });
    s.on("leads_assigned", (p: any) => {
      const count = Number(p?.count || 0);
      if (count > 0) {
        showAlert({ type: "LEADS_ASSIGNED", entityId: String(count), title: "Leads assigned", body: `${count} lead${count === 1 ? " was" : "s were"} assigned.` });
      }
    });
    s.on("call_logged", (p: any) => {
      const lead = p?.lead;
      if (!lead?._id) return;
      // My own call: the screen already confirmed it.
      if (String(p?.call?.user?._id ?? p?.call?.user) === userId) return void firstSighting(alertKey("CALL_LOGGED", lead._id));
      showAlert({ type: "CALL_LOGGED", entityId: lead._id, title: "Call logged", body: `${lead.name || "Lead"} · ${String(p?.call?.result || "COMPLETED").replace(/_/g, " ")}`, onPress: openLead(lead._id) });
    });
    s.on("followup_updated", (p: any) => {
      const f = p?.followUp;
      const leadId = f?.lead?._id;
      const title = FOLLOWUP_TITLES[p?.action];
      if (!leadId || !title) return;
      // My own change: the screen already confirmed it.
      if (p?.actorId === userId) return void firstSighting(alertKey(p.action, leadId));
      showAlert({ type: p.action, entityId: leadId, title, body: `${f.lead.name || "Lead"} · ${formatDateTime(f.scheduledAt)}`, onPress: openLead(leadId) });
    });
    s.on("followup_reminder", (p: any) => {
      const f = p?.followUp;
      const leadId = f?.lead?._id;
      if (!leadId) return;
      showAlert({
        type: "FOLLOWUP_REMINDER",
        entityId: leadId,
        title: "Follow-up reminder",
        body: `${f.lead.name || "Lead"} · ${formatDateTime(f.scheduledAt)}`,
        onPress: openLead(leadId),
      });
    });
    s.on("notification", (p: any) => {
      if (p?.type === "MENTION") showAlert({ type: "MENTION", entityId: p.leadId, title: "You were mentioned", body: "A teammate mentioned you in a lead note.", onPress: openLead(p.leadId) });
    });
    s.on("unassigned_leads", (p: any) =>
      showAlert({ type: "UNASSIGNED_LEADS", title: "Leads waiting for a salesperson", body: `${p?.count ?? "Some"} leads have no available salesperson.`, onPress: () => router.push("/leads") }),
    );
    s.on("whatsapp_message", (p: any) => {
      if (p?.status === "FAILED") toast.error("WhatsApp message failed", p?.error || "Open the lead for details");
    });
    s.on("user_status_changed", (p: any) => {
      if (p?.userId === userId && p?.isActive === false) useAuth.getState().logout({ remote: false });
    });

    const sub = AppState.addEventListener("change", (st) => {
      if (st === "active") {
        // Old data on screen reloads by itself on return (see query.ts); connecting does the rest.
        if (!s.connected) {
          justOpened = true;
          authRetried = false;
          s.connect();
        }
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

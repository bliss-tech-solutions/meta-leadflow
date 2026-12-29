import os from "node:os";
import crypto from "node:crypto";
import QRCode from "qrcode";
import pino from "pino";
import { Types } from "mongoose";
import { WhatsAppSession, WhatsAppMessage, WhatsAppSessionStatus } from "../../models/WhatsApp";
import { User } from "../../models/User";
import { Notification } from "../../models/Notification";
import { useMongoAuthState } from "./authState";
import { handleIncomingMessage } from "./autoReply";
import { logger } from "../../config/logger";
import { env } from "../../config/env";

type BaileysModule = typeof import("@whiskeysockets/baileys", { with: { "resolution-mode": "import" } });
type WASocket = ReturnType<BaileysModule["makeWASocket"]>;

type LiveSession = {
  sock: WASocket;
  status: WhatsAppSessionStatus;
  qr?: string; // data URL
  qrCount: number;
  stopping: boolean;
  /** When this socket was opened, to spot one that never finishes connecting. */
  createdAt: number;
  clearAuth: () => Promise<unknown>;
};

/** This server process. A WhatsApp login can only be used by one connection at a time. */
const INSTANCE = `${os.hostname()}:${process.pid}:${crypto.randomBytes(3).toString("hex")}`;
/** A server that hasn't confirmed its session for this long has stopped; another may take over. */
const LEASE_MS = 60_000;
/** Closing this many times in FLAP_WINDOW_MS means the session is unstable: retry slowly instead. */
const FLAP_LIMIT = 6;
const FLAP_WINDOW_MS = 10 * 60_000;
/** Retry interval for an unstable session. A saved login is never given up while it is valid. */
const SLOW_RETRY_MS = 5 * 60_000;
/** A socket still not connected after this long is stuck: close it so it reconnects. */
const STUCK_CONNECTING_MS = 90_000;
/** How long Connect waits for a saved login to come back before showing a new QR. */
const RESUME_WAIT_MS = 15_000;
/** WhatsApp: another connection logged in with the same credentials. */
const CONNECTION_REPLACED = 440;

export const OWNED_ELSEWHERE = "OWNED_ELSEWHERE";
const ownedElsewhereError = () =>
  Object.assign(new Error("WhatsApp is running on another server right now. Please try again in a minute."), {
    code: OWNED_ELSEWHERE,
    statusCode: 409,
  });

/**
 * Manages one Baileys socket per business.
 *
 * A linked device holds one live connection, so each session is leased to one server
 * process in the database. Another process (a second replica, the next deploy, or a
 * developer's computer using the same database) leaves it alone until the lease lapses.
 */
class WhatsAppSessionManager {
  private sessions = new Map<string, LiveSession>();
  private starting = new Map<string, Promise<void>>();
  private reconnectAttempts = new Map<string, number>();
  /** Businesses with a reconnect timer pending (no live socket for a moment, but not disconnected). */
  private reconnecting = new Set<string>();
  /** Last time a status check tried to resume a paired session, per business (cooldown). */
  private resumeAttempts = new Map<string, number>();
  private reconnectTimers = new Map<string, NodeJS.Timeout>();
  /** Recent unexpected closes per business, to stop endless reconnecting. */
  private closes = new Map<string, number[]>();
  private heartbeat: NodeJS.Timeout | null = null;
  /** Businesses whose owners were already told the connection is unstable (until it recovers). */
  private alerted = new Set<string>();
  /** WhatsApp Web version, cached so Connect doesn't wait on GitHub every click. */
  private cachedVersion: { version?: [number, number, number]; at: number } | null = null;
  private baileys: Promise<BaileysModule> | null = null;
  private io: any = null;
  private silentLogger = pino({ level: "silent" });

  setIO(io: any) {
    this.io = io;
  }

  /* ------------------------------ lease ------------------------------ */

  private ownedIds() {
    return [...new Set([...this.sessions.keys(), ...this.starting.keys(), ...this.reconnecting])];
  }

  /** Take (or keep) the lease on a business's session. False when another live server holds it. */
  private async claim(businessId: string) {
    const now = new Date();
    try {
      const doc = await WhatsAppSession.findOneAndUpdate(
        {
          business: businessId,
          $or: [{ owner: null }, { owner: INSTANCE }, { ownerSeenAt: { $lt: new Date(now.getTime() - LEASE_MS) } }],
        },
        { $set: { owner: INSTANCE, ownerSeenAt: now } },
        { upsert: true, new: true },
      );
      if (doc && !this.heartbeat) {
        this.heartbeat = setInterval(() => void this.renewLeases(), LEASE_MS / 3);
        this.heartbeat.unref?.();
      }
      return Boolean(doc);
    } catch (error: any) {
      // The upsert hit an existing session leased to someone else.
      if (error?.code === 11000) return false;
      throw error;
    }
  }

  private async renewLeases() {
    const ids = this.ownedIds();
    if (!ids.length) return;
    await WhatsAppSession.updateMany({ business: { $in: ids }, owner: INSTANCE }, { $set: { ownerSeenAt: new Date() } }).catch(() => {});
  }

  private async release(businessId: string) {
    await WhatsAppSession.updateOne({ business: businessId, owner: INSTANCE }, { $unset: { owner: 1, ownerSeenAt: 1 } }).catch(() => {});
  }

  /** Another running server holds this session (its lease is fresh). */
  ownedElsewhere(session?: { owner?: string | null; ownerSeenAt?: Date | null } | null) {
    return Boolean(
      session?.owner && session.owner !== INSTANCE && session.ownerSeenAt && Date.now() - new Date(session.ownerSeenAt).getTime() < LEASE_MS,
    );
  }

  /** Stop everything this server is doing for a business: socket, pending reconnect, opening. */
  private async stopLocal(businessId: string) {
    const timer = this.reconnectTimers.get(businessId);
    if (timer) clearTimeout(timer);
    this.reconnectTimers.delete(businessId);
    this.reconnecting.delete(businessId);
    await this.starting.get(businessId)?.catch(() => {});
    const live = this.sessions.get(businessId);
    if (live) {
      live.stopping = true;
      try {
        live.sock.end(undefined);
      } catch {}
      this.sessions.delete(businessId);
    }
    this.reconnectAttempts.delete(businessId);
    this.closes.delete(businessId);
  }

  private load() {
    // Baileys is ESM-only; the API compiles to CommonJS, so load it with a real dynamic import.
    if (!this.baileys) this.baileys = import("@whiskeysockets/baileys");
    return this.baileys;
  }

  private emit(businessId: string, event: string, payload: unknown) {
    this.io?.to(`business:${businessId}`).emit(event, payload);
    this.io?.to("role:ADMIN").emit(event, { businessId, ...(payload as object) });
  }

  private async setStatus(businessId: string, status: WhatsAppSessionStatus, extra: Record<string, unknown> = {}) {
    const live = this.sessions.get(businessId);
    if (live) live.status = status;
    const $set: Record<string, unknown> = { status };
    const $unset: Record<string, 1> = {};
    for (const [key, value] of Object.entries(extra)) {
      if (value === undefined) $unset[key] = 1;
      else $set[key] = value;
    }
    await WhatsAppSession.updateOne(
      { business: businessId },
      { $set, ...(Object.keys($unset).length ? { $unset } : {}) },
      { upsert: true },
    );
    this.emit(businessId, "whatsapp_status", { status, ...extra });
  }

  getLiveStatus(businessId: string) {
    const live = this.sessions.get(businessId);
    return live ? { status: live.status, qr: live.status === "QR" ? live.qr : undefined } : null;
  }

  /** A session is being opened, or a reconnect is scheduled. */
  isStarting(businessId: string) {
    return this.starting.has(businessId) || this.reconnecting.has(businessId);
  }

  /**
   * The database says this business was connected, but this server has no live socket
   * (restart, crash, failed restore). Resume it in the background once a minute at most.
   * Returns true when a resume is under way.
   */
  resumeIfPaired(businessId: string, paired: boolean) {
    const serverless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NETLIFY);
    if (!env.WA_ENABLED || serverless || !paired) return false;
    if (this.sessions.has(businessId) || this.isStarting(businessId)) return true;
    const last = this.resumeAttempts.get(businessId) || 0;
    if (Date.now() - last < 60_000) return false;
    this.resumeAttempts.set(businessId, Date.now());
    this.start(businessId).catch(async (error) => {
      if (error?.code === OWNED_ELSEWHERE) return;
      // Keep the saved login: the restore check tries again every minute.
      logger.error("[whatsapp] resume failed", { businessId, error: error?.message });
      await this.setStatus(businessId, "CONNECTING", { lastError: "Reconnecting WhatsApp… LeadFlow retries automatically." }).catch(() => {});
    });
    return true;
  }

  /** After Connect: wait briefly for the first QR (or an instant reconnect) so the caller gets it in the response. */
  async waitForPairingState(businessId: string, timeoutMs = 12_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const live = this.sessions.get(businessId);
      if (!live && !this.starting.has(businessId)) return;
      if (live && (live.status === "CONNECTED" || (live.status === "QR" && live.qr))) return;
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  private async latestVersion(baileys: BaileysModule) {
    const SIX_HOURS = 6 * 60 * 60_000;
    if (this.cachedVersion && Date.now() - this.cachedVersion.at < SIX_HOURS) return this.cachedVersion.version;
    try {
      const res = await Promise.race([
        baileys.fetchLatestBaileysVersion({ signal: AbortSignal.timeout(4_000) } as any),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("version lookup timed out")), 4_500)),
      ]);
      this.cachedVersion = { version: res.version as [number, number, number], at: Date.now() };
    } catch {
      // Fall back to Baileys' bundled version; retry the lookup in 10 minutes.
      this.cachedVersion = { version: this.cachedVersion?.version, at: Date.now() - SIX_HOURS + 10 * 60_000 };
    }
    return this.cachedVersion.version;
  }

  isConnected(businessId: string) {
    return this.sessions.get(businessId)?.status === "CONNECTED";
  }

  connectedBusinessIds() {
    return [...this.sessions.entries()].filter(([, s]) => s.status === "CONNECTED").map(([id]) => id);
  }

  /** Start (or resume) a session. Emits QR codes to the business room until scanned. */
  async start(businessId: string, opts: { userId?: string } = {}) {
    if (!env.WA_ENABLED) throw new Error("WhatsApp integration is disabled on this server");
    if (this.sessions.has(businessId)) return;
    const inflight = this.starting.get(businessId);
    if (inflight) return inflight;

    const p = (async () => {
      if (!(await this.claim(businessId))) throw ownedElsewhereError();
      try {
        await this.open(businessId, opts);
      } catch (error) {
        this.sessions.delete(businessId);
        await this.release(businessId);
        throw error;
      }
    })().finally(() => this.starting.delete(businessId));
    this.starting.set(businessId, p);
    return p;
  }

  private async open(businessId: string, opts: { userId?: string }) {
    const baileys = await this.load();
    const makeWASocket = (baileys as any).default ?? baileys.makeWASocket;
    const { DisconnectReason, Browsers, makeCacheableSignalKeyStore, jidNormalizedUser } = baileys;

    const { state, saveCreds, clear } = await useMongoAuthState(businessId, baileys);

    const version = await this.latestVersion(baileys);

    const sock: WASocket = makeWASocket({
      version,
      auth: { creds: state.creds as any, keys: makeCacheableSignalKeyStore(state.keys as any, this.silentLogger as any) },
      logger: this.silentLogger as any,
      browser: Browsers.ubuntu("LeadFlow CRM"),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      generateHighQualityLinkPreview: false,
    });

    const live: LiveSession = { sock, status: "CONNECTING", qrCount: 0, stopping: false, clearAuth: clear, createdAt: Date.now() };
    this.sessions.set(businessId, live);
    await this.setStatus(businessId, "CONNECTING", opts.userId ? { connectedBy: opts.userId } : {});

    sock.ev.on("creds.update", () => {
      saveCreds().catch((error) => logger.error("[whatsapp] failed to save creds", { businessId, error: error?.message }));
    });

    sock.ev.on("connection.update", async (update: any) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        live.qrCount += 1;
        // WhatsApp rotates the QR ~every 20s. Give up after ~6 rotations (~2 minutes).
        if (live.qrCount > 6) {
          live.stopping = true;
          await this.setStatus(businessId, "DISCONNECTED", { lastError: "QR code expired. Click Connect to try again." });
          try {
            sock.end(undefined);
          } catch {}
          return;
        }
        try {
          live.qr = await QRCode.toDataURL(qr, { margin: 1, width: 300 });
        } catch {
          live.qr = undefined;
        }
        live.status = "QR";
        await WhatsAppSession.updateOne({ business: businessId }, { $set: { status: "QR" } }, { upsert: true });
        this.emit(businessId, "whatsapp_qr", { qr: live.qr, expiresInSeconds: 20 });
      }

      if (connection === "open") {
        this.reconnectAttempts.delete(businessId);
        this.alerted.delete(businessId);
        const me = sock.user;
        const phone = me?.id ? jidNormalizedUser(me.id).split("@")[0] : undefined;
        live.qr = undefined;
        await this.setStatus(businessId, "CONNECTED", {
          phone,
          displayName: me?.name || me?.verifiedName || undefined,
          lastConnectedAt: new Date(),
          lastError: undefined,
        });
        logger.info("[whatsapp] connected", { businessId });
      }

      if (connection === "close") {
        const code = (lastDisconnect?.error as any)?.output?.statusCode;
        if (this.sessions.get(businessId) === live) this.sessions.delete(businessId);
        // Stopped on purpose (cancel, new QR, logout, QR timeout): the caller handles the rest.
        // Checked first so an old socket can never wipe the credentials of a new pairing.
        if (live.stopping) return;

        if (code === DisconnectReason.loggedOut || code === DisconnectReason.forbidden) {
          await clear();
          await this.release(businessId);
          await this.setStatus(businessId, "LOGGED_OUT", {
            lastDisconnectedAt: new Date(),
            lastError: "WhatsApp was logged out from the phone. Scan the QR code again to reconnect.",
            phone: undefined,
          });
          await this.notifyOwners(businessId, "WhatsApp disconnected", "Your WhatsApp was logged out. Open Settings → WhatsApp and scan the QR code again.");
          return;
        }

        // Transient close (network, restart-required after pairing, server restart...). Reconnect with backoff.
        const wasPaired = Boolean((state.creds as any)?.me?.id);
        if (!wasPaired && code !== DisconnectReason.restartRequired) {
          await this.setStatus(businessId, "DISCONNECTED", { lastError: "Connection closed before the QR code was scanned." });
          return;
        }

        // Never give up on a saved login that is still valid: retry quickly at first, then
        // every 5 minutes if it keeps dropping, and tell the owner once.
        const attempt = (this.reconnectAttempts.get(businessId) || 0) + 1;
        this.reconnectAttempts.set(businessId, attempt);
        let flapping = false;
        if (code !== DisconnectReason.restartRequired) {
          const now = Date.now();
          const recent = (this.closes.get(businessId) || []).filter((t) => now - t < FLAP_WINDOW_MS);
          recent.push(now);
          this.closes.set(businessId, recent);
          flapping = recent.length >= FLAP_LIMIT;
        }
        const unstable = flapping || attempt > 8;
        const replaced = code === CONNECTION_REPLACED;
        const delay =
          code === DisconnectReason.restartRequired
            ? 500
            : unstable
              ? SLOW_RETRY_MS
              : replaced
                ? 30_000 // another connection took over: give it time to go away
                : Math.min(60_000, 2_000 * 2 ** (attempt - 1));

        await this.setStatus(
          businessId,
          "CONNECTING",
          unstable
            ? {
                lastDisconnectedAt: new Date(),
                lastError: replaced
                  ? "This WhatsApp login is also being used by another server or computer. LeadFlow keeps retrying; if it doesn't recover, show a new QR code."
                  : "WhatsApp keeps disconnecting. LeadFlow retries every 5 minutes; if it doesn't recover, show a new QR code and scan it again.",
              }
            : {},
        );
        if (unstable && !this.alerted.has(businessId)) {
          this.alerted.add(businessId);
          logger.warn("[whatsapp] unstable connection, retrying slowly", { businessId, code, attempt });
          await this.notifyOwners(
            businessId,
            "WhatsApp keeps disconnecting",
            "LeadFlow keeps reconnecting your WhatsApp automatically. If instant replies stop, open WhatsApp settings and scan a new QR code.",
          );
        }
        this.reconnecting.add(businessId);
        this.reconnectTimers.set(
          businessId,
          setTimeout(() => {
            this.reconnectTimers.delete(businessId);
            this.reconnecting.delete(businessId);
            this.start(businessId).catch((error) => {
              if (error?.code === OWNED_ELSEWHERE) return;
              logger.error("[whatsapp] reconnect failed", { businessId, error: error?.message });
            });
          }, delay),
        );
      }
    });

    // Incoming messages: a lead answering the instant-welcome menu gets a quick reply.
    // Handled off the socket's event loop so a slow DB call never stalls WhatsApp.
    sock.ev.on("messages.upsert", ({ messages, type }: any) => {
      if (type !== "notify" || !Array.isArray(messages)) return;
      for (const m of messages) {
        if (m?.key?.fromMe) continue;
        setImmediate(() => void handleIncomingMessage(businessId, m));
      }
    });

    // Delivery / read receipts for messages we sent.
    sock.ev.on("messages.update", async (updates: any[]) => {
      for (const u of updates) {
        const id = u?.key?.id;
        const status = u?.update?.status;
        if (!id || typeof status !== "number" || !u?.key?.fromMe) continue;
        // proto.WebMessageInfo.Status: 2 SERVER_ACK, 3 DELIVERY_ACK, 4 READ, 5 PLAYED
        const set: Record<string, unknown> = {};
        if (status >= 4) {
          set.status = "READ";
          set.readAt = new Date();
        } else if (status === 3) {
          set.status = "DELIVERED";
          set.deliveredAt = new Date();
        } else continue;

        const order = status >= 4 ? ["QUEUED", "SENDING", "SENT", "DELIVERED"] : ["QUEUED", "SENDING", "SENT"];
        const msg = await WhatsAppMessage.findOneAndUpdate(
          { business: businessId, waMessageIds: id, status: { $in: order } },
          { $set: set },
          { new: true },
        )
          .select("_id lead status")
          .lean();
        if (msg) this.emit(businessId, "whatsapp_message", { messageId: String(msg._id), leadId: String(msg.lead), status: msg.status });
      }
    });
  }

  private async notifyOwners(businessId: string, title: string, message: string) {
    try {
      const owners = await User.find({ role: "BUSINESS", business: businessId, isActive: true }).select("_id").lean();
      if (owners.length) {
        await Notification.insertMany(
          owners.map((o) => ({ user: o._id, type: "WHATSAPP_STATUS", title, message, entityType: "Business", entityId: businessId })),
        );
      }
    } catch {}
  }

  /** Disconnect and forget the linked device (logs out on the phone too). */
  async logout(businessId: string) {
    // A pending reconnect would otherwise bring the old login back.
    const timer = this.reconnectTimers.get(businessId);
    if (timer) clearTimeout(timer);
    this.reconnectTimers.delete(businessId);
    this.reconnecting.delete(businessId);
    await this.starting.get(businessId)?.catch(() => {});
    const live = this.sessions.get(businessId);
    if (live) {
      live.stopping = true;
      try {
        await live.sock.logout();
      } catch {
        try {
          live.sock.end(undefined);
        } catch {}
      }
      await live.clearAuth();
      this.sessions.delete(businessId);
    } else {
      const baileys = await this.load();
      const { clear } = await useMongoAuthState(businessId, baileys);
      await clear();
    }
    this.closes.delete(businessId);
    this.reconnectAttempts.delete(businessId);
    await this.release(businessId);
    await this.setStatus(businessId, "DISCONNECTED", { phone: undefined, lastDisconnectedAt: new Date(), lastError: undefined });
  }

  /**
   * Stop connecting (a QR on screen, or a stuck reconnect) without touching stored
   * credentials. Always ends in DISCONNECTED, so the screens can never stay on "Connecting".
   */
  async cancel(businessId: string) {
    await this.stopLocal(businessId);
    await this.release(businessId);
    await this.setStatus(businessId, "DISCONNECTED");
  }

  /**
   * "Show QR code". Already connected: nothing to do. A saved login is reused first, so
   * linking again never logs the phone out needlessly; only if it doesn't come back within
   * 15 seconds (or `fresh` is asked for) does it start over with a new QR.
   */
  async connect(businessId: string, opts: { userId?: string; fresh?: boolean } = {}) {
    if (this.isConnected(businessId)) return;
    if (!opts.fresh && (await this.hasSavedLogin(businessId))) {
      // Reconnect now instead of waiting for a pending retry.
      const timer = this.reconnectTimers.get(businessId);
      if (timer) clearTimeout(timer);
      this.reconnectTimers.delete(businessId);
      this.reconnecting.delete(businessId);
      // A socket that is already trying gets a clean restart with the saved login.
      const live = this.sessions.get(businessId);
      if (live && live.status !== "CONNECTED") {
        live.stopping = true;
        try {
          live.sock.end(undefined);
        } catch {}
        this.sessions.delete(businessId);
      }
      await this.start(businessId, opts);
      if (await this.waitForOpen(businessId, RESUME_WAIT_MS)) return;
    }
    await this.startFresh(businessId, opts);
  }

  private async hasSavedLogin(businessId: string) {
    const baileys = await this.load();
    const { state } = await useMongoAuthState(businessId, baileys);
    return Boolean((state.creds as any)?.me?.id);
  }

  /** True once connected; false on timeout or if WhatsApp asks for a QR (the saved login is gone). */
  private async waitForOpen(businessId: string, timeoutMs: number) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const live = this.sessions.get(businessId);
      if (live?.status === "CONNECTED") return true;
      if (live?.status === "QR") return false;
      // Gone for good (e.g. logged out on the phone), not just between retries.
      if (!live && !this.isStarting(businessId)) return false;
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  }

  /**
   * Make sure a business that should be connected is (or is being) connected. Called when
   * messages are waiting, so an instant reply never sits waiting for the next minute's check.
   */
  async ensureConnected(businessId: string) {
    if (this.isConnected(businessId) || this.sessions.has(businessId) || this.isStarting(businessId)) return;
    const session = await WhatsAppSession.findOne({ business: businessId, status: { $in: ["CONNECTED", "CONNECTING"] }, phone: { $exists: true } })
      .select("owner ownerSeenAt")
      .lean();
    if (!session || this.ownedElsewhere(session as any)) return;
    this.resumeIfPaired(businessId, true);
  }

  /**
   * Link again from scratch: stop whatever is running, forget the old login and show a
   * new QR. Used by "Show a new QR code" and when a saved login can't be reused.
   */
  async startFresh(businessId: string, opts: { userId?: string } = {}) {
    if (!env.WA_ENABLED) throw new Error("WhatsApp integration is disabled on this server");
    if (!(await this.claim(businessId))) throw ownedElsewhereError();
    await this.stopLocal(businessId);
    const baileys = await this.load();
    await (await useMongoAuthState(businessId, baileys)).clear();
    await this.setStatus(businessId, "DISCONNECTED", { phone: undefined, displayName: undefined, lastError: undefined });
    await this.start(businessId, opts);
  }

  /**
   * Reconnect every business that was connected: on boot, and again every minute for
   * sessions no running server holds (e.g. the previous deploy just stopped).
   */
  async restoreAll() {
    if (!env.WA_ENABLED) return;
    // A socket that never finished connecting is stuck: close it so the normal reconnect runs.
    for (const [id, live] of this.sessions) {
      if (live.status === "CONNECTING" && Date.now() - live.createdAt > STUCK_CONNECTING_MS) {
        logger.warn("[whatsapp] connection stuck, restarting it", { businessId: id });
        try {
          live.sock.end(new Error("Connection stuck while connecting"));
        } catch {}
      }
    }
    const sessions = await WhatsAppSession.find({ status: { $in: ["CONNECTED", "CONNECTING"] }, phone: { $exists: true } })
      .select("business owner ownerSeenAt")
      .lean();
    let restoring = 0;
    for (const s of sessions) {
      const id = String(s.business);
      if (this.sessions.has(id) || this.isStarting(id) || this.ownedElsewhere(s)) continue;
      restoring++;
      this.start(id).catch((error) => {
        if (error?.code !== OWNED_ELSEWHERE) logger.error("[whatsapp] restore failed", { businessId: id, error: error?.message });
      });
      await new Promise((r) => setTimeout(r, 1500));
    }
    if (restoring) logger.info("[whatsapp] restoring sessions", { count: restoring });
  }

  async shutdown() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    const ids = this.ownedIds();
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
    this.reconnectTimers.clear();
    for (const [, live] of this.sessions) {
      live.stopping = true;
      try {
        live.sock.end(undefined);
      } catch {}
    }
    this.sessions.clear();
    // Hand the sessions over right away instead of making the next server wait for the lease.
    if (ids.length) await WhatsAppSession.updateMany({ business: { $in: ids }, owner: INSTANCE }, { $unset: { owner: 1, ownerSeenAt: 1 } }).catch(() => {});
  }

  /** Resolve a phone number to a WhatsApp JID, or null when the number is not on WhatsApp. */
  async resolveJid(businessId: string, phone: string): Promise<string | null> {
    const live = this.sessions.get(businessId);
    if (!live || live.status !== "CONNECTED") throw new Error("WhatsApp is not connected");
    const result = await live.sock.onWhatsApp(phone);
    const hit = result?.find((r) => r.exists);
    return hit ? hit.jid : null;
  }

  async sendText(businessId: string, jid: string, text: string) {
    const live = this.sessions.get(businessId);
    if (!live || live.status !== "CONNECTED") throw new Error("WhatsApp is not connected");
    const sent = await live.sock.sendMessage(jid, { text });
    return sent?.key?.id || null;
  }

  async sendDocument(businessId: string, jid: string, doc: { url: string; fileName: string; mimetype: string }) {
    const live = this.sessions.get(businessId);
    if (!live || live.status !== "CONNECTED") throw new Error("WhatsApp is not connected");
    const isImage = doc.mimetype.startsWith("image/");
    const sent = await live.sock.sendMessage(
      jid,
      isImage
        ? { image: { url: doc.url }, caption: doc.fileName, mimetype: doc.mimetype }
        : { document: { url: doc.url }, fileName: doc.fileName, mimetype: doc.mimetype },
    );
    return sent?.key?.id || null;
  }
}

export const whatsappManager = new WhatsAppSessionManager();

export function isValidObjectId(id: unknown) {
  return Types.ObjectId.isValid(String(id));
}

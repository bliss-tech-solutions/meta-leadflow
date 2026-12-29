import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* In-memory stand-ins for the database and Baileys. */
const m = vi.hoisted(() => ({
  session: null as any,
  paired: true,
  sockets: [] as any[],
  clears: 0,
  notified: 0,
}));

const BIZ_ID = "6ae32f1b9a3e4f8d30abc8d7";
const matches = (doc: any, f: any): boolean =>
  Object.entries(f).every(([k, v]: [string, any]) => {
    if (k === "$or") return v.some((c: any) => matches(doc, c));
    if (k === "business") return true;
    if (v && typeof v === "object" && "$lt" in v) return doc[k] != null && doc[k] < v.$lt;
    if (v === undefined) return true;
    if (v === null) return doc[k] == null;
    return doc[k] === v;
  });
const apply = (u: any) => {
  m.session = m.session || {};
  Object.assign(m.session, u.$set || {});
  for (const k of Object.keys(u.$unset || {})) delete m.session[k];
};

vi.mock("../src/config/env", () => ({ env: { WA_ENABLED: true } }));
vi.mock("../src/config/logger", () => ({ logger: { info() {}, warn() {}, error() {} } }));
vi.mock("../src/models/User", () => ({ User: { find: () => ({ select: () => ({ lean: async () => [{ _id: "owner" }] }) }) } }));
vi.mock("../src/models/Notification", () => ({
  Notification: {
    insertMany: async () => {
      m.notified++;
      return [];
    },
  },
}));
vi.mock("../src/services/whatsapp/autoReply", () => ({ handleIncomingMessage() {} }));
vi.mock("qrcode", () => ({ default: { toDataURL: async () => "data:qr" } }));
vi.mock("../src/models/WhatsApp", () => ({
  WhatsAppMessage: {},
  WhatsAppSession: {
    findOneAndUpdate: async (f: any, u: any) => {
      if (m.session && !matches(m.session, f)) {
        throw Object.assign(new Error("dup"), { code: 11000 });
      }
      apply(u);
      return { ...m.session };
    },
    updateOne: async (f: any, u: any) => {
      if (!m.session || matches(m.session, f)) apply(u);
    },
    findOne: (f: any) => ({
      select: () => ({ lean: async () => (m.session && matches(m.session, { ...f, status: undefined, phone: undefined }) && ["CONNECTED", "CONNECTING"].includes(m.session.status) && m.session.phone ? { ...m.session } : null) }),
    }),
    find: () => ({
      select: () => ({
        lean: async () => (m.session && ["CONNECTED", "CONNECTING"].includes(m.session.status) && m.session.phone ? [{ business: BIZ_ID, ...m.session }] : []),
      }),
    }),
    updateMany: async (f: any, u: any) => {
      if (m.session && matches(m.session, f)) apply(u);
    },
  },
}));
vi.mock("../src/services/whatsapp/authState", () => ({
  useMongoAuthState: async () => ({
    state: { creds: m.paired ? { me: { id: "919999990000@s.whatsapp.net" } } : {}, keys: {} },
    saveCreds: async () => {},
    clear: async () => {
      m.clears++;
      m.paired = false;
    },
  }),
}));
vi.mock("@whiskeysockets/baileys", () => ({
  default: () => {
    const ev = new EventEmitter();
    const sock: any = { ev, user: { id: "919999990000:1@s.whatsapp.net" }, ended: false, end() { sock.ended = true; }, logout: async () => {} };
    m.sockets.push(sock);
    return sock;
  },
  DisconnectReason: { loggedOut: 401, forbidden: 403, restartRequired: 515 },
  Browsers: { ubuntu: () => [] },
  makeCacheableSignalKeyStore: (k: any) => k,
  jidNormalizedUser: (j: string) => j.replace(/:\d+/, ""),
  fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1] }),
}));

import { whatsappManager, OWNED_ELSEWHERE } from "../src/services/whatsapp/sessionManager";

const BIZ = "6ae32f1b9a3e4f8d30abc8d7";
const last = () => m.sockets[m.sockets.length - 1];
const update = async (u: any) => {
  for (const l of last().ev.listeners("connection.update")) await l(u);
};
const open = () => update({ connection: "open" });
const close = (code: number) => update({ connection: "close", lastDisconnect: { error: { output: { statusCode: code } } } });

describe("WhatsApp session", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    m.session = { status: "CONNECTED", phone: "919999990000" };
    m.paired = true;
    m.sockets = [];
    m.clears = 0;
    m.notified = 0;
  });
  afterEach(async () => {
    await whatsappManager.shutdown();
    vi.useRealTimers();
  });

  it("never gives up on a saved login: a session that keeps dropping retries every 5 minutes", async () => {
    await whatsappManager.start(BIZ);
    // Each round: the connection opens, drops, and the server retries with a new one.
    for (let i = 0; i < 5; i++) {
      await open();
      await close(500);
      await vi.advanceTimersByTimeAsync(61_000);
    }
    expect(m.sockets).toHaveLength(6);
    await open();
    await close(500); // 6th drop in 10 minutes: unstable
    expect(m.session.status).toBe("CONNECTING");
    expect(m.session.lastError).toMatch(/every 5 minutes/);
    expect(m.notified).toBe(1);
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(m.sockets).toHaveLength(6); // waiting, not hammering
    await vi.advanceTimersByTimeAsync(61_000);
    expect(m.sockets).toHaveLength(7); // still trying
    expect(m.clears).toBe(0); // the saved login is kept

    await open(); // recovers
    expect(m.session.status).toBe("CONNECTED");
    expect(m.session.lastError).toBeUndefined();
  });

  it("Show QR code reuses the saved login when it still works", async () => {
    m.session.status = "DISCONNECTED";
    const connecting = whatsappManager.connect(BIZ);
    await vi.advanceTimersByTimeAsync(0);
    await open();
    await vi.advanceTimersByTimeAsync(500);
    await connecting;
    expect(m.clears).toBe(0);
    expect(m.session.status).toBe("CONNECTED");
  });

  it("Show QR code shows a new QR when the saved login doesn't come back", async () => {
    const connecting = whatsappManager.connect(BIZ);
    await vi.advanceTimersByTimeAsync(16_000);
    await connecting;
    expect(m.clears).toBe(1);
    expect(m.sockets).toHaveLength(2);
    await update({ qr: "pairing-code" });
    expect(whatsappManager.getLiveStatus(BIZ)?.status).toBe("QR");
  });

  it("reconnects straight away when a message is waiting", async () => {
    await whatsappManager.ensureConnected(BIZ);
    await vi.advanceTimersByTimeAsync(0);
    expect(m.sockets).toHaveLength(1);
    m.session.status = "DISCONNECTED"; // the owner cancelled: respected
    await whatsappManager.shutdown();
    m.sockets = [];
    await vi.advanceTimersByTimeAsync(61_000);
    await whatsappManager.ensureConnected(BIZ);
    expect(m.sockets).toHaveLength(0);
  });

  it("restarts a connection that is stuck connecting", async () => {
    await whatsappManager.start(BIZ);
    const stuck = last();
    await vi.advanceTimersByTimeAsync(91_000);
    const restoring = whatsappManager.restoreAll();
    await vi.advanceTimersByTimeAsync(2_000);
    await restoring;
    expect(stuck.ended).toBe(true);
  });

  it("cancel ends a stuck reconnect for good", async () => {
    await whatsappManager.start(BIZ);
    await close(500);
    expect(m.session.status).toBe("CONNECTING");
    await whatsappManager.cancel(BIZ);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(m.session.status).toBe("DISCONNECTED");
    expect(m.sockets).toHaveLength(1);
  });

  it("Show QR code starts over from any state and shows a QR", async () => {
    await whatsappManager.start(BIZ);
    await close(500); // stuck reconnecting
    await whatsappManager.startFresh(BIZ);
    expect(m.clears).toBe(1);
    await update({ qr: "pairing-code" });
    expect(whatsappManager.getLiveStatus(BIZ)).toEqual({ status: "QR", qr: "data:qr" });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(m.sockets).toHaveLength(2); // the old reconnect never fired
  });

  it("an old socket closing late cannot wipe a new pairing", async () => {
    await whatsappManager.start(BIZ);
    const old = last();
    await whatsappManager.startFresh(BIZ);
    m.paired = true; // the new QR was scanned
    for (const l of old.ev.listeners("connection.update")) await l({ connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    expect(m.clears).toBe(1);
    expect(m.session.status).not.toBe("LOGGED_OUT");
  });

  it("leaves a session alone while another server holds it, and takes over when that server stops", async () => {
    m.session.owner = "render-instance";
    m.session.ownerSeenAt = new Date();
    await expect(whatsappManager.start(BIZ)).rejects.toMatchObject({ code: OWNED_ELSEWHERE });
    await whatsappManager.restoreAll();
    expect(m.sockets).toHaveLength(0);
    expect(m.session.status).toBe("CONNECTED");

    m.session.ownerSeenAt = new Date(Date.now() - 61_000);
    const restoring = whatsappManager.restoreAll();
    await vi.advanceTimersByTimeAsync(2_000); // restores are spaced 1.5s apart
    await restoring;
    expect(m.sockets).toHaveLength(1);
    expect(m.session.owner).not.toBe("render-instance");
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ autoReply: null as any, setting: null as any, business: null as any }));
const lean = (v: () => unknown) => ({ select: () => ({ lean: async () => v() }) });
vi.mock("../src/models/WhatsApp", () => ({ WhatsAppAutoReply: { findOne: () => lean(() => m.autoReply) }, WhatsAppMessage: {} }));
vi.mock("../src/models/PlatformSetting", () => ({
  PlatformSetting: { findOne: () => lean(() => m.setting), updateOne: async (_f: any, u: any) => void (m.setting = { value: u.$set.value }) },
}));
vi.mock("../src/models/Business", () => ({
  Business: {
    findById: () => lean(() => m.business),
    updateOne: async (_f: any, u: any) => {
      m.business = { settings: u.$set ? { whatsappDailyLimit: u.$set["settings.whatsappDailyLimit"] } : {} };
      return { matchedCount: 1 };
    },
  },
}));
vi.mock("../src/config/env", () => ({ env: { WA_DAILY_LIMIT: 150, WA_DEFAULT_COUNTRY_CODE: "91" } }));

import { DEFAULT_WELCOME_BODY, getAutoReplyConfig, renderWelcome } from "../src/services/whatsapp/autoReply";
import { WHATSAPP_FOOTER, renderTemplate, withFooter } from "../src/services/whatsapp/template";
import { dailyLimitFor, setBusinessDailyLimit, setDefaultDailyLimit } from "../src/services/whatsapp/limits";

const ctx = { lead: { name: "Priya Shah" }, project: { name: "Skyline Residency", location: "Baner, Pune" }, business: { name: "Baroda Business" } };

describe("instant reply", () => {
  beforeEach(() => {
    m.autoReply = null;
  });

  it("is always on, with no menu or brochure, whatever was stored before", async () => {
    m.autoReply = { enabled: false, quickRepliesEnabled: true, attachBrochure: true };
    const config = await getAutoReplyConfig("b1");
    expect(config).toMatchObject({ enabled: true, quickRepliesEnabled: false, attachBrochure: false, welcomeBody: DEFAULT_WELCOME_BODY });
  });

  it("is a short thank-you that says the enquiry was received", async () => {
    const text = renderWelcome(await getAutoReplyConfig("b1"), ctx as any);
    expect(text).toBe(
      "Hi Priya 👋\n\nThank you for your interest in *Skyline Residency*. We've received your enquiry, and our team will get in touch with you shortly.\n\nStay connected with us!\n*Baroda Business*",
    );
    expect(text).not.toMatch(/Reply with a number|Brochure/);
  });

  it("still reads well without a name or a project", async () => {
    const text = renderWelcome(await getAutoReplyConfig("b1"), { lead: {}, project: null, business: null } as any);
    expect(text).toMatch(/^Hi 👋\n\nThank you for your interest\. We've received/);
    expect(text).not.toContain("**");
    expect(renderTemplate("Interest in *{{project}}* · {{business}}", { lead: {}, project: null, business: { name: "Go Hive" } } as any)).toBe("Interest in *Go Hive* · Go Hive");
  });
});

describe("footer", () => {
  it("shows TBS without bold marks, with the website link", () => {
    expect(WHATSAPP_FOOTER).toBe("— Powered by TBS · https://www.blisssolution.in");
    expect(withFooter("Hello")).toBe(`Hello\n\n${WHATSAPP_FOOTER}`);
  });

  it("replaces the old bold footer instead of adding a second one", () => {
    expect(withFooter("Hello\n\n— Powered by *TBS* · https://www.blisssolution.in")).toBe(`Hello\n\n${WHATSAPP_FOOTER}`);
  });
});

describe("daily WhatsApp limit", () => {
  it("uses the server default until an admin sets one, and a business's own limit over it", async () => {
    m.setting = null;
    m.business = { settings: {} };
    expect(await dailyLimitFor("b1")).toBe(150);

    await setDefaultDailyLimit(80);
    expect(await dailyLimitFor("b1")).toBe(80);

    await setBusinessDailyLimit("b1", 300);
    expect(await dailyLimitFor("b1")).toBe(300);

    await setBusinessDailyLimit("b1", null); // back to the default
    expect(await dailyLimitFor("b1")).toBe(80);
  });
});

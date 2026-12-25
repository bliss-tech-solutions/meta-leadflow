import { describe, expect, it } from "vitest";
import { DEFAULT_QUICK_REPLIES, matchQuickReply, quickReplyMenu, renderWelcome } from "../src/services/whatsapp/autoReply";

describe("matchQuickReply", () => {
  const opts = DEFAULT_QUICK_REPLIES;
  it("matches plain digits and common variants", () => {
    expect(matchQuickReply("1", opts)?.key).toBe("1");
    expect(matchQuickReply(" 2 ", opts)?.key).toBe("2");
    expect(matchQuickReply("3.", opts)?.key).toBe("3");
    expect(matchQuickReply("4)", opts)?.key).toBe("4");
    expect(matchQuickReply("2️⃣", opts)?.key).toBe("2");
    expect(matchQuickReply("Option 1", opts)?.key).toBe("1");
  });
  it("matches an option label", () => {
    expect(matchQuickReply("book a site visit", opts)?.key).toBe("2");
  });
  it("ignores normal chat and unknown numbers", () => {
    expect(matchQuickReply("Hi, what is the price of 2 BHK?", opts)).toBeNull();
    expect(matchQuickReply("9", opts)).toBeNull();
    expect(matchQuickReply("12", opts)).toBeNull();
    expect(matchQuickReply("", opts)).toBeNull();
  });
});

describe("renderWelcome", () => {
  const ctx = {
    lead: { name: "Rahul Sharma" },
    project: { name: "Venezia", location: "Vadodara", products: [{ type: "2BHK", priceRange: "45L - 55L" }] },
    business: { name: "TBS Realty", contactNo: "+91 90000 00000" },
    sender: { name: "Asha" },
  };
  const config = { enabled: true, welcomeBody: "Hi {{first_name}}, thanks for your interest in *{{project}}* at {{location}}.", attachBrochure: true, quickRepliesEnabled: true, quickReplies: DEFAULT_QUICK_REPLIES, replyWindowHours: 72 };

  it("fills project details and appends the menu", () => {
    const text = renderWelcome(config, ctx as any);
    expect(text).toContain("Hi Rahul, thanks for your interest in *Venezia* at Vadodara.");
    expect(text).toContain("Reply with a number:");
    expect(text).toContain("1️⃣ Brochure & price list");
    expect(text).toContain("4️⃣ Location");
  });
  it("omits the menu when quick replies are off", () => {
    expect(renderWelcome({ ...config, quickRepliesEnabled: false }, ctx as any)).not.toContain("Reply with a number");
  });
  it("builds the numbered menu", () => {
    expect(quickReplyMenu(DEFAULT_QUICK_REPLIES.slice(0, 2))).toBe("Reply with a number:\n1️⃣ Brochure & price list\n2️⃣ Book a site visit");
  });
});

import { WHATSAPP_FOOTER, withFooter } from "../src/services/whatsapp/template";

describe("withFooter", () => {
  it("appends the fixed TBS footer with the website link", () => {
    expect(withFooter("Hello")).toBe(`Hello\n\n${WHATSAPP_FOOTER}`);
    expect(WHATSAPP_FOOTER).toContain("TBS");
    expect(WHATSAPP_FOOTER).toContain("https://www.blisssolution.in");
  });
  it("is idempotent and works for empty bodies", () => {
    expect(withFooter(withFooter("Hi"))).toBe(withFooter("Hi"));
    expect(withFooter("")).toBe(WHATSAPP_FOOTER);
  });
});

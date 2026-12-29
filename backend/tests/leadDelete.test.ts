import { beforeEach, expect, it, vi } from "vitest";

// Hoisted with the mocks: records every database call the deletion makes.
const { m, model } = vi.hoisted(() => {
  const m = { calls: [] as string[] };
  const model = (name: string, extra: Record<string, unknown> = {}) => ({
    deleteMany: async (f: any) => (m.calls.push(`${name}.deleteMany ${JSON.stringify(f)}`), { deletedCount: name === "Lead" ? 2 : 0 }),
    updateMany: async (f: any, u: any) => (m.calls.push(`${name}.updateMany ${JSON.stringify(f)} ${JSON.stringify(u)}`), {}),
    ...extra,
  });
  return { m, model };
});
vi.mock("../src/config/logger", () => ({ logger: { info() {}, warn() {} } }));
vi.mock("../src/models/Lead", () => ({ Lead: model("Lead", { distinct: async (_k: string, f: any) => f._id.$in.filter((id: string) => id !== "missing") }) }));
vi.mock("../src/models/Activity", () => ({ Activity: model("Activity") }));
vi.mock("../src/models/Call", () => ({ Call: model("Call") }));
vi.mock("../src/models/FollowUp", () => ({ FollowUp: model("FollowUp") }));
vi.mock("../src/models/Note", () => ({ Note: model("Note") }));
vi.mock("../src/models/Notification", () => ({ Notification: model("Notification") }));
vi.mock("../src/models/Document", () => ({ LeadDocument: model("LeadDocument") }));
vi.mock("../src/models/WebhookEvent", () => ({ WebhookEvent: model("WebhookEvent") }));
vi.mock("../src/models/WhatsApp", () => ({ WhatsAppMessage: model("WhatsAppMessage") }));

import { deleteLeads } from "../src/services/leadDelete.service";

beforeEach(() => {
  m.calls = [];
});

it("deletes the leads and everything that belongs only to them", async () => {
  expect(await deleteLeads(["a", "b", "missing"], "admin")).toBe(2);
  const touched = m.calls.join("\n");
  for (const name of ["Activity", "Call", "FollowUp", "Note", "WhatsAppMessage", "LeadDocument"]) {
    expect(touched).toContain(`${name}.deleteMany {"lead":{"$in":["a","b"]}}`);
  }
  expect(touched).toContain(`Notification.deleteMany {"entityType":"Lead","entityId":{"$in":["a","b"]}}`);
  // The webhook audit trail and other leads are kept, only unlinked.
  expect(touched).toContain(`WebhookEvent.updateMany {"lead":{"$in":["a","b"]}} {"$unset":{"lead":1}}`);
  expect(touched).toContain(`Lead.updateMany {"duplicateOf":{"$in":["a","b"]}} {"$unset":{"duplicateOf":1}}`);
  expect(m.calls.at(-1)).toBe(`Lead.deleteMany {"_id":{"$in":["a","b"]}}`);
});

it("does nothing when none of the leads exist", async () => {
  expect(await deleteLeads(["missing"])).toBe(0);
  expect(m.calls).toEqual([]);
});

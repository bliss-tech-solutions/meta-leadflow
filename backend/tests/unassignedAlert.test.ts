import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ leads: [] as any[], insertMany: vi.fn(), emit: vi.fn() }));

/** Small in-memory Lead collection: enough to honour the once-per-lead claim. */
vi.mock("../src/models/Lead", () => ({
  Lead: {
    find: () => ({ sort: () => ({ limit: async () => m.leads.map((l) => ({ ...l })) }) }),
    updateMany: async (filter: any, update: any) => {
      const wanted = filter.unassignedAlertAt ?? undefined;
      const hits = m.leads.filter((l) => filter._id.$in.includes(l._id) && l.unassignedAlertAt === wanted);
      hits.forEach((l) => (l.unassignedAlertAt = update.$set?.unassignedAlertAt));
      return { modifiedCount: hits.length };
    },
  },
}));
vi.mock("../src/models/Notification", () => ({ Notification: { insertMany: m.insertMany } }));
vi.mock("../src/models/User", () => ({ User: { find: () => ({ select: () => ({ lean: async () => [{ _id: "admin" }] }) }) } }));
// No active project means nobody can take the lead.
vi.mock("../src/models/BusinessProject", () => ({ BusinessProject: { findById: () => ({ select: () => ({ lean: async () => null }) }) } }));

import { assignUnassignedLeads } from "../src/services/leadDelivery.service";

const io = { to: () => ({ emit: m.emit }) };
const lead = (_id: string) => ({ _id, businessProject: "507f1f77bcf86cd799439011" });

describe("leads waiting for a salesperson", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    m.leads = [lead("a"), lead("b")];
  });

  it("alerts once and never repeats for the same leads", async () => {
    for (let i = 0; i < 3; i++) expect(await assignUnassignedLeads(io)).toEqual({ assigned: 0, stillWaiting: 2 });
    expect(m.insertMany).toHaveBeenCalledTimes(1);
    expect(m.insertMany.mock.calls[0][0][0].message).toContain("2 leads are waiting");
    expect(m.emit).toHaveBeenCalledTimes(1);
  });

  it("alerts only about a newly waiting lead", async () => {
    await assignUnassignedLeads(io);
    m.leads.push(lead("c"));
    await assignUnassignedLeads(io);
    expect(m.insertMany).toHaveBeenCalledTimes(2);
    expect(m.insertMany.mock.calls[1][0][0].message).toContain("1 lead is waiting");
  });

  it("tries again when saving the alert failed", async () => {
    m.insertMany.mockRejectedValueOnce(new Error("db down"));
    await expect(assignUnassignedLeads(io)).rejects.toThrow("db down");
    expect(m.emit).not.toHaveBeenCalled();
    await assignUnassignedLeads(io);
    expect(m.insertMany).toHaveBeenCalledTimes(2);
  });
});

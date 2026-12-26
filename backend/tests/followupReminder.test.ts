import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  claim: vi.fn(),
  updateMany: vi.fn(),
  insertMany: vi.fn(),
  logActivity: vi.fn(),
}));

vi.mock("../src/models/FollowUp", () => ({ FollowUp: { findOneAndUpdate: m.claim, updateMany: m.updateMany, updateOne: vi.fn() } }));
vi.mock("../src/models/Notification", () => ({ Notification: { insertMany: m.insertMany } }));
vi.mock("../src/models/User", () => ({ User: { find: () => ({ select: () => ({ lean: async () => [{ _id: "admin" }, { _id: "owner" }] }) }) } }));
vi.mock("../src/utils/activity", () => ({ logActivity: m.logActivity }));

import { processFollowupReminders } from "../src/services/followupReminder.service";

/** Mimics the mongoose query chain ending in lean(). */
const query = (doc: unknown) => {
  const q: any = { populate: () => q, lean: async () => doc };
  return q;
};

const HOUR = 60 * 60 * 1000;
const followup = () => {
  const scheduledAt = new Date(Date.now() + 24 * HOUR - 1000);
  return { _id: "f1", type: "CALL", scheduledAt, reminderAt: new Date(scheduledAt.getTime() - 24 * HOUR), user: { _id: "owner" }, lead: { _id: "lead1", name: "Asha" } };
};

describe("24-hour follow-up reminder", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    m.claim.mockImplementation(() => query(null));
    m.logActivity.mockResolvedValue(undefined);
  });

  it("claims only follow-ups whose 24h point has passed and that were not reminded yet", async () => {
    await processFollowupReminders(null);
    const [filter] = m.claim.mock.calls[0];
    expect(filter.status).toBe("PENDING");
    expect(filter.$and[0].$or[0].reminderAt.$lte.getTime()).toBeLessThanOrEqual(Date.now());
    expect(filter.$and[1].$or).toContainEqual({ reminder24hSentAt: null });
  });

  it("notifies admins and the owner once, saying tomorrow", async () => {
    m.claim.mockImplementationOnce(() => query(followup()));
    expect(await processFollowupReminders(null)).toBe(1);
    expect(m.insertMany).toHaveBeenCalledTimes(1);
    const docs = m.insertMany.mock.calls[0][0];
    expect(docs.map((d: any) => d.user)).toEqual(["admin", "owner"]);
    expect(docs[0]).toMatchObject({ type: "FOLLOWUP_REMINDER", entityId: "lead1" });
    expect(docs[0].message).toContain("Asha has a CALL follow-up tomorrow at");
    expect(m.updateMany).not.toHaveBeenCalled();
  });

  it("sends no other reminder close to the appointment", async () => {
    await processFollowupReminders(null);
    expect(m.claim).toHaveBeenCalledTimes(1);
    expect(m.insertMany).not.toHaveBeenCalled();
  });

  it("releases the claim so a failed reminder is retried", async () => {
    m.claim.mockImplementationOnce(() => query(followup()));
    m.insertMany.mockRejectedValueOnce(new Error("db down"));
    expect(await processFollowupReminders(null)).toBe(0);
    expect(m.updateMany).toHaveBeenCalledWith({ _id: { $in: ["f1"] } }, { $unset: { reminder24hSentAt: 1 } });
  });

  it("does not send twice when only the timeline entry fails", async () => {
    m.claim.mockImplementationOnce(() => query(followup()));
    m.logActivity.mockRejectedValueOnce(new Error("log down"));
    expect(await processFollowupReminders(null)).toBe(1);
    expect(m.updateMany).not.toHaveBeenCalled();
  });
});

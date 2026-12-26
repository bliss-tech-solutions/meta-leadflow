import { expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ saved: null as any, writes: 0 }));
const later = () => new Promise((r) => setTimeout(r, 5));

vi.mock("../src/models/PushToken", () => ({
  PushToken: {
    findOne: async () => (await later(), m.saved),
    deleteMany: async () => later(),
    findOneAndUpdate: async () => {
      await later();
      m.writes++;
      return (m.saved = { _id: "p1" });
    },
  },
}));

import { registerPushToken } from "../src/services/push.service";

it("saves a phone once when it sends the same registration many times", async () => {
  const params = { userId: "u1", token: "ExponentPushToken[abc]", platform: "android" as const, app: "PARTNER" as const };
  await Promise.all(Array.from({ length: 5 }, () => registerPushToken(params)));
  await registerPushToken(params);
  expect(m.writes).toBe(1);
});

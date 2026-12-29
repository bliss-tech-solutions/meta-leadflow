import { Schema, model } from "mongoose";

/** Platform-wide settings an admin can change without a deploy (one document per key). */
export interface IPlatformSetting {
  key: string;
  value: unknown;
  updatedBy?: Schema.Types.ObjectId;
}

const schema = new Schema<IPlatformSetting>(
  {
    key: { type: String, required: true, unique: true },
    value: Schema.Types.Mixed,
    updatedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);

export const PlatformSetting = model<IPlatformSetting>("PlatformSetting", schema);

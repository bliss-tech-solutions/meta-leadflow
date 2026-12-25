import { Schema, model, Document, Types } from "mongoose";
import { trackBackgroundTask } from "../utils/backgroundTasks";

export interface INotification extends Document {
  user: Types.ObjectId;
  type: string;
  title: string;
  message: string;
  entityType?: string;
  entityId?: string;
  readAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<INotification>(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    type: {
      type: String,
      default: "SYSTEM",
      index: true,
    },
    title: {
      type: String,
      required: true,
    },
    message: {
      type: String,
      required: true,
    },
    entityType: String,
    entityId: String,
    readAt: Date,
  },
  { timestamps: true },
);

schema.index({ user: 1, readAt: 1, createdAt: -1 });
// The list endpoint pages newest-first by _id for one user.
schema.index({ user: 1, _id: -1 });

/*
 * Every stored notification is also delivered as a phone push (respecting the
 * user's preferences). Centralising it here means no code path can create an
 * in-app notification and forget the push, or vice versa.
 */
function dispatchPush(docs: any[]) {
  if (!docs.length) return;
  // Tracked so serverless hosts (Vercel) finish sending before the response ends.
  // Lazy import avoids a circular dependency (push.service -> User model).
  void trackBackgroundTask(
    new Promise<void>((resolve) => {
      setImmediate(async () => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { pushForNotifications } = require("../services/push.service") as typeof import("../services/push.service");
          await pushForNotifications(docs.map((d) => (d.toObject ? d.toObject() : d)));
        } catch {
          /* push is best-effort */
        } finally {
          resolve();
        }
      });
    }),
  );
}

schema.pre("save", function () {
  (this as any).$locals.wasNew = this.isNew;
});
schema.post("save", function (doc) {
  if ((doc as any).$locals?.wasNew) dispatchPush([doc]);
});
schema.post("insertMany", function (docs: any[]) {
  dispatchPush(Array.isArray(docs) ? docs : [docs]);
});

export const Notification = model<INotification>("Notification", schema);

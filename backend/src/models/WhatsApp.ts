import { Schema, model, Types, Document } from "mongoose";

/* ------------------------------------------------------------------ */
/* Session: one linked WhatsApp device per business                    */
/* ------------------------------------------------------------------ */

export type WhatsAppSessionStatus = "DISCONNECTED" | "CONNECTING" | "QR" | "CONNECTED" | "LOGGED_OUT";

export interface IWhatsAppSession extends Document {
  business: Types.ObjectId;
  status: WhatsAppSessionStatus;
  phone?: string;
  displayName?: string;
  connectedBy?: Types.ObjectId;
  lastConnectedAt?: Date;
  lastDisconnectedAt?: Date;
  lastError?: string;
  /** The server instance running this session, and when it last confirmed it (lease). */
  owner?: string;
  ownerSeenAt?: Date;
}

const sessionSchema = new Schema<IWhatsAppSession>(
  {
    business: { type: Schema.Types.ObjectId, ref: "Business", required: true, unique: true },
    status: {
      type: String,
      enum: ["DISCONNECTED", "CONNECTING", "QR", "CONNECTED", "LOGGED_OUT"],
      default: "DISCONNECTED",
      index: true,
    },
    phone: String,
    displayName: String,
    connectedBy: { type: Schema.Types.ObjectId, ref: "User" },
    lastConnectedAt: Date,
    lastDisconnectedAt: Date,
    lastError: String,
    owner: String,
    ownerSeenAt: Date,
  },
  { timestamps: true },
);

export const WhatsAppSession = model<IWhatsAppSession>("WhatsAppSession", sessionSchema);

/* ------------------------------------------------------------------ */
/* Auth state: Baileys credentials + signal keys, AES-256-GCM encrypted */
/* ------------------------------------------------------------------ */

export interface IWhatsAppAuthKey extends Document {
  business: Types.ObjectId;
  key: string;
  value: string;
}

const authKeySchema = new Schema<IWhatsAppAuthKey>(
  {
    business: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    key: { type: String, required: true },
    value: { type: String, required: true },
  },
  { timestamps: true },
);
authKeySchema.index({ business: 1, key: 1 }, { unique: true });

export const WhatsAppAuthKey = model<IWhatsAppAuthKey>("WhatsAppAuthKey", authKeySchema);

/* ------------------------------------------------------------------ */
/* Outbound message log + send queue                                   */
/* ------------------------------------------------------------------ */

/** MANUAL = sent by a person; AUTO_WELCOME / QUICK_REPLY = automatic (priority lane). */
export type WhatsAppMessageKind = "MANUAL" | "AUTO_WELCOME" | "QUICK_REPLY";
export const AUTO_MESSAGE_KINDS: WhatsAppMessageKind[] = ["AUTO_WELCOME", "QUICK_REPLY"];

export type WhatsAppMessageStatus = "QUEUED" | "SENDING" | "SENT" | "DELIVERED" | "READ" | "FAILED" | "CANCELLED";

export interface IWhatsAppMessage extends Document {
  business: Types.ObjectId;
  lead: Types.ObjectId;
  /** Missing for automatic messages (sent by the system). */
  sentBy?: Types.ObjectId;
  kind: WhatsAppMessageKind;
  /** Quick-reply option that produced this message (e.g. "1"). */
  quickReplyKey?: string;
  to: string;
  /** WhatsApp JID the message went to (used to match the lead's replies). */
  jid?: string;
  body: string;
  template?: Types.ObjectId;
  documents: { documentId?: Types.ObjectId; name: string; storageKey?: string; url?: string; mimeType?: string }[];
  status: WhatsAppMessageStatus;
  waMessageIds: string[];
  error?: string;
  attempts: number;
  nextAttemptAt?: Date;
  sentAt?: Date;
  deliveredAt?: Date;
  readAt?: Date;
  createdAt: Date;
}

const messageSchema = new Schema<IWhatsAppMessage>(
  {
    business: { type: Schema.Types.ObjectId, ref: "Business", required: true, index: true },
    lead: { type: Schema.Types.ObjectId, ref: "Lead", required: true, index: true },
    sentBy: { type: Schema.Types.ObjectId, ref: "User" },
    kind: { type: String, enum: ["MANUAL", "AUTO_WELCOME", "QUICK_REPLY"], default: "MANUAL", index: true },
    quickReplyKey: String,
    to: { type: String, required: true },
    jid: { type: String, index: true },
    body: { type: String, default: "", maxlength: 4096 },
    template: { type: Schema.Types.ObjectId, ref: "MessageTemplate" },
    documents: {
      type: [
        {
          documentId: Schema.Types.ObjectId,
          name: String,
          storageKey: String,
          url: String,
          mimeType: String,
        },
      ],
      default: [],
    },
    status: {
      type: String,
      enum: ["QUEUED", "SENDING", "SENT", "DELIVERED", "READ", "FAILED", "CANCELLED"],
      default: "QUEUED",
      index: true,
    },
    waMessageIds: { type: [String], default: [], index: true },
    error: String,
    attempts: { type: Number, default: 0 },
    nextAttemptAt: Date,
    sentAt: Date,
    deliveredAt: Date,
    readAt: Date,
  },
  { timestamps: true },
);
messageSchema.index({ business: 1, status: 1, createdAt: 1 });
messageSchema.index({ business: 1, sentAt: -1 });
messageSchema.index({ business: 1, kind: 1, status: 1, createdAt: 1 });
// At most one automatic welcome per lead, even if a webhook is delivered twice.
messageSchema.index({ lead: 1, kind: 1 }, { unique: true, partialFilterExpression: { kind: "AUTO_WELCOME" } });

export const WhatsAppMessage = model<IWhatsAppMessage>("WhatsAppMessage", messageSchema);

/* ------------------------------------------------------------------ */
/* Message templates                                                    */
/* ------------------------------------------------------------------ */

export interface IMessageTemplate extends Document {
  business: Types.ObjectId;
  name: string;
  body: string;
  defaultDocumentIds: Types.ObjectId[];
  isDefault: boolean;
  createdBy?: Types.ObjectId;
}

const templateSchema = new Schema<IMessageTemplate>(
  {
    business: { type: Schema.Types.ObjectId, ref: "Business", required: true, index: true },
    name: { type: String, required: true, maxlength: 80 },
    body: { type: String, required: true, maxlength: 4000 },
    defaultDocumentIds: { type: [Schema.Types.ObjectId], default: [] },
    isDefault: { type: Boolean, default: false },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);

export const MessageTemplate = model<IMessageTemplate>("MessageTemplate", templateSchema);

/* ------------------------------------------------------------------ */
/* Instant welcome + quick replies (one config per business)           */
/* ------------------------------------------------------------------ */

export interface IQuickReplyOption {
  key: string;
  label: string;
  reply: string;
  sendBrochure: boolean;
  notifySales: boolean;
}

export interface IWhatsAppAutoReply extends Document {
  business: Types.ObjectId;
  enabled: boolean;
  welcomeBody: string;
  attachBrochure: boolean;
  quickRepliesEnabled: boolean;
  quickReplies: IQuickReplyOption[];
  /** Replies are answered automatically for this many hours after the welcome. */
  replyWindowHours: number;
  updatedBy?: Types.ObjectId;
}

const autoReplySchema = new Schema<IWhatsAppAutoReply>(
  {
    business: { type: Schema.Types.ObjectId, ref: "Business", required: true, unique: true },
    enabled: { type: Boolean, default: false },
    welcomeBody: { type: String, default: "", maxlength: 3000 },
    attachBrochure: { type: Boolean, default: true },
    quickRepliesEnabled: { type: Boolean, default: true },
    quickReplies: {
      type: [
        {
          _id: false,
          key: { type: String, required: true, maxlength: 2 },
          label: { type: String, required: true, maxlength: 60 },
          reply: { type: String, default: "", maxlength: 2000 },
          sendBrochure: { type: Boolean, default: false },
          notifySales: { type: Boolean, default: false },
        },
      ],
      default: undefined,
    },
    replyWindowHours: { type: Number, default: 72, min: 1, max: 720 },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);

export const WhatsAppAutoReply = model<IWhatsAppAutoReply>("WhatsAppAutoReply", autoReplySchema);

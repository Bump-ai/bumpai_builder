import { randomBytes } from "node:crypto";
import mongoose, { Schema, type Document, type Model } from "mongoose";
import {
  SUPPORT_TICKET_CATEGORIES,
  SUPPORT_TICKET_PRIORITIES,
  SUPPORT_TICKET_STATUSES,
  type SupportTicketCategory,
  type SupportTicketPriority,
  type SupportTicketStatus,
} from "../support/ticketValidation.js";

export interface ISupportTicket extends Document {
  userId: string;
  userEmail?: string;
  ticketNumber: string;
  subject: string;
  description: string;
  category: SupportTicketCategory;
  appLink?: string;
  status: SupportTicketStatus;
  priority: SupportTicketPriority;
  clientRequestId?: string;
  lastActivityAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

function createTicketNumber(): string {
  const time = Date.now().toString(36).toUpperCase();
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  return `BUMP-${time}-${suffix}`;
}

const SupportTicketSchema = new Schema<ISupportTicket>(
  {
    userId: { type: String, required: true, trim: true },
    userEmail: { type: String, trim: true, lowercase: true },
    ticketNumber: { type: String, required: true, default: createTicketNumber },
    subject: { type: String, required: true, trim: true, minlength: 3, maxlength: 160 },
    description: { type: String, required: true, trim: true, minlength: 10, maxlength: 10_000 },
    category: { type: String, enum: SUPPORT_TICKET_CATEGORIES, required: true },
    appLink: { type: String, maxlength: 2_048 },
    status: { type: String, enum: SUPPORT_TICKET_STATUSES, default: "open", required: true },
    priority: {
      type: String,
      enum: SUPPORT_TICKET_PRIORITIES,
      default: "medium",
      required: true,
    },
    clientRequestId: { type: String, maxlength: 100 },
    lastActivityAt: { type: Date, default: Date.now, required: true },
  },
  { timestamps: true },
);

SupportTicketSchema.index({ ticketNumber: 1 }, { unique: true });
SupportTicketSchema.index({ userId: 1, createdAt: -1 });
SupportTicketSchema.index({ userId: 1, status: 1, createdAt: -1 });
SupportTicketSchema.index({ status: 1, priority: 1, lastActivityAt: -1 });
SupportTicketSchema.index({ lastActivityAt: -1 });
SupportTicketSchema.index(
  { userId: 1, clientRequestId: 1 },
  {
    unique: true,
    partialFilterExpression: { clientRequestId: { $type: "string" } },
  },
);

const SupportTicket: Model<ISupportTicket> =
  (mongoose.models.SupportTicket as Model<ISupportTicket> | undefined) ||
  mongoose.model<ISupportTicket>("SupportTicket", SupportTicketSchema);

export default SupportTicket;

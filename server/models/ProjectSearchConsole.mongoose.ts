import mongoose from "mongoose";
import type { WrappedDataKey } from "../services/credentials/EnvelopeEncryptionService.js";

type Pending = {
  _id: string; projectId?: string; workspaceId?: string; userId: string; site?: string; expiresAt: Date; verifier: WrappedDataKey; connectionId?: string; scopes?: string[]; popup?: boolean; accountOnly?: boolean; shareWorkspace?: boolean; sharedWith?: string[];
};
const pending = new mongoose.Schema<Pending>({
  _id: String, projectId: String, workspaceId: String, userId: String, site: String, expiresAt: Date, verifier: mongoose.Schema.Types.Mixed, connectionId: String, scopes: [String], popup: Boolean, accountOnly: Boolean, shareWorkspace: Boolean, sharedWith: [String],
}, { versionKey: false });
pending.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const SearchConsoleAuthorization = mongoose.model("SearchConsoleAuthorization", pending);

type Connection = {
  _id: string; site?: string; credential: WrappedDataKey; connectedAt: Date; verificationToken?: string;
  ownerId?: string; workspaceId?: string; name?: string; selectedScopes?: string[];
  sharedWith?: string[]; shareWorkspace?: boolean; approval?: "ask" | "allow"; enabled?: boolean;
};
export const SearchConsoleConnection = mongoose.model("SearchConsoleConnection", new mongoose.Schema<Connection>({
  _id: String, site: String, credential: mongoose.Schema.Types.Mixed, connectedAt: Date, verificationToken: String,
  ownerId: String, workspaceId: String, name: String, selectedScopes: [String], sharedWith: [String],
  shareWorkspace: Boolean, approval: { type: String, enum: ["ask", "allow"], default: "ask" }, enabled: { type: Boolean, default: true },
}, { versionKey: false }));

const link = new mongoose.Schema<{ _id: string; connectionId: string; site?: string; verificationToken?: string }>({
  _id: String, connectionId: { type: String, index: true }, site: String, verificationToken: String,
}, { versionKey: false });
export const SearchConsoleLink = mongoose.model("SearchConsoleLink", link);

const approval = new mongoose.Schema({
  projectId: { type: String, required: true }, userId: { type: String, required: true }, connectionId: { type: String, required: true },
  site: { type: String, required: true }, connectedAt: { type: Date, required: true }, kind: { type: String, enum: ["approval", "reconnect"], required: true },
  operation: String, scopes: [String], status: { type: String, default: "pending" }, result: mongoose.Schema.Types.Mixed,
  expiresAt: { type: Date, required: true },
}, { timestamps: true });
approval.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const ConnectorApproval = mongoose.model("ConnectorApproval", approval);

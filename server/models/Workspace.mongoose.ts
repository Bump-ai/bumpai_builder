import mongoose, { Schema, Document } from 'mongoose';

import type { GovernedConnector, CreationPolicy } from '../../src/lib/builder/connector-administration.js';

interface WorkspaceSocials {
  github?: string;
  x?: string;
  linkedin?: string;
  instagram?: string;
  youtube?: string;
}

interface WorkspaceCustomLink {
  label: string;
  url: string;
}

interface WorkspaceShowcaseProject {
  projectId: string;
  order: number;
}

export interface IWorkspace extends Document {
  name: string;
  handle: string;
  avatar?: string;
  banner?: string;
  bio?: string;
  location?: string;
  socials?: WorkspaceSocials;
  customLinks?: WorkspaceCustomLink[];
  showcaseProjects?: WorkspaceShowcaseProject[];
  profileVisibility?: 'public' | 'private';
  creditsBalance: number;
  creditsConsumed: number;
  reservedCredits: number;
  creditLimit?: number;
  defaultProjectVisibility?: 'workspace' | 'invited';
  allowInviteLinks: boolean;
  allowPublicPreviewLinks: boolean;
  publishAccessLevel: 'owner' | 'admin' | 'editor';
  allowDataCollection: boolean;
  connectorCreation?: Partial<Record<GovernedConnector, CreationPolicy>>;
  connectorPolicyRevision?: number;
  publicationRevision?: number;
  supabaseConnectorEnabled?: boolean;
  stripeConnectorEnabled?: boolean;
  shopifyConnectorEnabled?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const WorkspaceSocialsSchema: Schema = new Schema({
  github: { type: String },
  x: { type: String },
  linkedin: { type: String },
  instagram: { type: String },
  youtube: { type: String },
}, { _id: false });

const WorkspaceCustomLinkSchema: Schema = new Schema({
  label: { type: String, required: true },
  url: { type: String, required: true },
}, { _id: false });

const WorkspaceShowcaseProjectSchema: Schema = new Schema({
  projectId: { type: String, required: true },
  order: { type: Number, required: true },
}, { _id: false });

const WorkspaceSchema: Schema = new Schema({
  name: { type: String, required: true },
  handle: { type: String, required: true, unique: true },
  avatar: { type: String },
  banner: { type: String },
  bio: { type: String },
  location: { type: String },
  socials: { type: WorkspaceSocialsSchema },
  customLinks: { type: [WorkspaceCustomLinkSchema] },
  showcaseProjects: { type: [WorkspaceShowcaseProjectSchema] },
  profileVisibility: { type: String, enum: ['public', 'private'], default: 'public' },
  creditsBalance: { type: Number, default: 0 },
  creditsConsumed: { type: Number, default: 0 },
  reservedCredits: { type: Number, default: 0 },
  creditLimit: { type: Number },
  defaultProjectVisibility: { type: String, enum: ['workspace', 'invited'], default: 'workspace' },
  allowInviteLinks: { type: Boolean, default: true },
  allowPublicPreviewLinks: { type: Boolean, default: true },
  publishAccessLevel: { type: String, enum: ['owner', 'admin', 'editor'], default: 'admin' },
  allowDataCollection: { type: Boolean, default: true },
  connectorCreation: {
    resend: { type: String, enum: ['none', 'admins', 'editors'] },
    github: { type: String, enum: ['none', 'admins', 'editors'] },
    google_search_console: { type: String, enum: ['none', 'admins', 'editors'] },
  },
  connectorPolicyRevision: { type: Number, default: 0 },
  publicationRevision: Number,
  supabaseConnectorEnabled: { type: Boolean, default: true },
  stripeConnectorEnabled: { type: Boolean, default: true },
  shopifyConnectorEnabled: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
}, {
  timestamps: true
});

const Workspace = mongoose.models.Workspace || mongoose.model<IWorkspace>('Workspace', WorkspaceSchema);
export default Workspace;

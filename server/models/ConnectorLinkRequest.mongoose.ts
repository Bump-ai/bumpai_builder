import mongoose from 'mongoose';
import type { ProjectConnectorId } from '../../src/lib/builder/connectors.js';

const schema = new mongoose.Schema<{
  projectId: string; userId: string; connector: ProjectConnectorId;
  setup?: 'new' | 'existing'; shopifyDomain?: string; resumedAt?: Date;
  shopifyCheckpoint?: { tool: string; input: Record<string, unknown>; completed: number };
  status: 'pending' | 'linked' | 'skipped'; expiresAt: Date;
}>({
  projectId: { type: String, required: true }, userId: { type: String, required: true },
  connector: { type: String, enum: ['resend', 'github', 'google_search_console', 'stripe', 'shopify'], required: true },
  setup: { type: String, enum: ['new', 'existing'] }, shopifyDomain: String, resumedAt: Date,
  shopifyCheckpoint: { type: mongoose.Schema.Types.Mixed, select: false },
  status: { type: String, enum: ['pending', 'linked', 'skipped'], default: 'pending' },
  expiresAt: { type: Date, required: true },
}, { versionKey: false });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const ConnectorLinkRequestModel = mongoose.model('ConnectorLinkRequest', schema);

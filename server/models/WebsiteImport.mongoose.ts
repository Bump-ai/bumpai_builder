import mongoose, { Schema } from 'mongoose';
import type { WebsiteCandidate, WebsiteImportManifest } from '../../src/lib/builder/website-import.js';
export interface WebsiteImportRecord {
  _id: string; userId: string; projectId?: string; origin: string; startUrl: string;
  status: 'discovering' | 'selecting' | 'capturing' | 'ready' | 'failed';
  candidates: WebsiteCandidate[]; selectedIds: string[]; warnings: string[];
  manifest?: WebsiteImportManifest; error?: string; expiresAt: Date;
}
const schema = new Schema<WebsiteImportRecord>({
  _id: String, userId: { type: String, required: true, index: true }, projectId: { type: String, index: true },
  origin: String, startUrl: String, status: String,
  candidates: [Schema.Types.Mixed], selectedIds: [String], warnings: [String],
  manifest: Schema.Types.Mixed, error: String, expiresAt: { type: Date, index: { expires: 0 } },
}, { timestamps: true });
export default mongoose.models.WebsiteImport as mongoose.Model<WebsiteImportRecord> || mongoose.model<WebsiteImportRecord>('WebsiteImport', schema);

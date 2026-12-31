import mongoose from "mongoose";
import type { SeoCheck, SeoReview } from "../../src/lib/builder/seo.js";

type SavedReport = Pick<SeoReview, "findings" | "preview" | "partial">;
interface StoredReview {
  _id: string;
  revision?: string;
  report?: SavedReport;
  scannedAt?: Date;
  lease?: string;
  leaseUntil?: Date;
  failed?: boolean;
  ignored?: SeoCheck[];
  repair?: { revision: string; findings: SeoCheck[] };
}

export const ProjectSeoReview = mongoose.model("ProjectSeoReview", new mongoose.Schema<StoredReview>({
  _id: String,
  revision: String,
  report: mongoose.Schema.Types.Mixed,
  scannedAt: Date,
  lease: String,
  leaseUntil: Date,
  failed: Boolean,
  ignored: [String],
  repair: mongoose.Schema.Types.Mixed,
}, { versionKey: false }));

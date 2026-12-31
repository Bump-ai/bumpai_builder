import mongoose, { Schema } from "mongoose";

const schema = new Schema({
  key: { type: String, required: true, unique: true },
  requestHash: { type: String, required: true },
  status: { type: String, enum: ["reserved", "done"], required: true },
  result: { type: Schema.Types.Mixed, select: false },
  expiresAt: { type: Date, required: true, expires: 0 },
});

export const AppSupabaseFunctionReceipt = mongoose.models.AppSupabaseFunctionReceipt ||
  mongoose.model("AppSupabaseFunctionReceipt", schema);

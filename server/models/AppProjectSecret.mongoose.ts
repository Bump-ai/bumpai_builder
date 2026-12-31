import mongoose, { Schema } from "mongoose";

const secret = new Schema(
  {
    projectId: { type: String, required: true },
    environment: { type: String, required: true },
    name: { type: String, required: true },
    revision: { type: Number, required: true },
    ciphertext: { type: String, required: true, select: false },
    iv: { type: String, required: true, select: false },
    tag: { type: String, required: true, select: false },
  },
  { timestamps: true },
);
secret.index({ projectId: 1, environment: 1, name: 1 }, { unique: true });

export const AppProjectSecret =
  mongoose.models.AppProjectSecret ||
  mongoose.model("AppProjectSecret", secret);

import mongoose, { Schema } from "mongoose";

const grant = new Schema(
  {
    projectId: { type: String, required: true },
    environment: { type: String, required: true },
    name: { type: String, required: true },
    version: { type: String, required: true },
    revision: { type: Number, required: true },
    active: { type: Boolean, required: true },
    bindings: [
      { _id: false, name: String, secretId: String, revision: Number },
    ],
    actor: { type: String, required: true, select: false },
  },
  { timestamps: true },
);
grant.index(
  { projectId: 1, environment: 1, name: 1, version: 1 },
  { unique: true },
);
export const AppFunctionSecretGrant =
  mongoose.models.AppFunctionSecretGrant ||
  mongoose.model("AppFunctionSecretGrant", grant);

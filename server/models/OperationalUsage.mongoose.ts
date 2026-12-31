import mongoose, { Schema } from 'mongoose';
import { createHash } from 'node:crypto';

const presence = new Schema({ _id: String, seenAt: { type: Date, required: true, expires: 86400 } }, { versionKey: false });
const generation = new Schema({
  _id: String, projectId: { type: Schema.Types.ObjectId, required: true },
  actor: String, startedAt: { type: Date, required: true, expires: 93 * 86400 },
}, { versionKey: false });

const Presence = mongoose.models.OperationalPresence || mongoose.model('OperationalPresence', presence, 'operationalPresence');
const Generation = mongoose.models.OperationalGeneration || mongoose.model('OperationalGeneration', generation, 'operationalGenerations');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export async function markOperationsStarted() {
  await mongoose.connection.collection<{ _id: string }>('operationalConfig').updateOne({ _id: 'activity-v1' },
    { $setOnInsert: { startedAt: new Date() } }, { upsert: true });
}

export async function recordPresence(userId: string) {
  await Presence.updateOne({ _id: hash(userId) }, { $max: { seenAt: new Date() } }, { upsert: true });
}

export async function recordGenerationStart(projectId: string, requestId: string, userId: string) {
  await Generation.updateOne({ _id: hash(JSON.stringify([projectId, requestId])) }, {
    $setOnInsert: { projectId, startedAt: new Date(), actor: userId.startsWith('share:') ? null : hash(userId) },
  }, { upsert: true });
}

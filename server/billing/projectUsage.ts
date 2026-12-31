import { Types } from 'mongoose';
import CreditGrant from '../models/CreditGrant.mongoose.js';
import CreditTransaction from '../models/CreditTransaction.mongoose.js';
import { TokenUsage } from '../models/TokenUsage.mongoose.js';
import { emptyUsageDay, type ProjectUsage, type UsageCategory, type UsageFunding, type UsageRange } from '../../src/lib/builder/project-usage.js';

const dayMs = 86_400_000;
const purchased = ['monthly', 'upgrade_delta', 'addon', 'topup'];

export async function getProjectUsage(
  project: { _id: Types.ObjectId; aiProjectId: Types.ObjectId; workspaceId?: Types.ObjectId },
  range: UsageRange,
  now = new Date(),
): Promise<ProjectUsage> {
  const start = new Date(Math.floor(now.getTime() / dayMs) * dayMs - (range - 1) * dayMs);
  const days = Array.from({ length: range }, (_, index) =>
    emptyUsageDay(new Date(start.getTime() + index * dayMs).toISOString().slice(0, 10)));
  const workspaceId = project.workspaceId;
  if (!workspaceId) return { days, byok: { minutes: 0, textTokens: 0 } };
  const window = { $gte: start, $lte: now };
  const [debits, tokens] = await Promise.all([
    CreditTransaction.aggregate<{
      _id: { date: string; category: UsageCategory; funding: UsageFunding };
      credits: number;
      minutes: number;
    }>([
      { $match: { workspaceId, projectId: project._id, type: 'consume', amount: { $lt: 0 }, createdAt: window } },
      // Reduce multiple debits against the same grant before joining grant metadata.
      { $group: {
        _id: {
          date: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' } },
          category: { $switch: { branches: [
            { case: { $eq: ['$metadata.kind', 'image_generation'] }, then: 'images' },
            { case: { $eq: ['$providerMode', 'byok'] }, then: 'byok' },
          ], default: 'platform' } },
          grantId: '$grantId',
        },
        credits: { $sum: { $abs: '$amount' } },
        minutes: { $sum: '$builderRuntimeUsed' },
      } },
      { $lookup: {
        from: CreditGrant.collection.name,
        localField: '_id.grantId',
        foreignField: '_id',
        pipeline: [{ $match: { workspaceId } }, { $project: { _id: 0, source: 1, grantKey: 1 } }],
        as: 'grants',
      } },
      { $set: { grant: { $first: '$grants' } } },
      { $group: {
        _id: {
          date: '$_id.date',
          category: '$_id.category',
          funding: { $switch: { branches: [
            { case: { $in: ['$grant.source', purchased] }, then: 'purchased' },
            { case: { $or: [
              { $eq: ['$grant.source', 'daily'] },
              { $eq: ['$grant.grantKey', `welcome:${workspaceId}`] },
            ] }, then: 'free' },
            { case: { $in: ['$grant.source', ['bonus', 'promotion', 'refund']] }, then: 'other' },
          ], default: 'unknown' } },
        },
        credits: { $sum: '$credits' },
        minutes: { $sum: '$minutes' },
      } },
    ]).option({ maxTimeMS: 5000 }),
    TokenUsage.aggregate<{ total: number }>([
      { $match: { workspaceId, projectId: project.aiProjectId, providerMode: 'byok', timestamp: window } },
      { $group: { _id: null, total: { $sum: '$totalTokens' } } },
    ]).option({ maxTimeMS: 5000 }),
  ]);
  const byDate = new Map(days.map(day => [day.date, day]));
  let minutes = 0;
  for (const { _id: { date, category, funding }, credits, minutes: runtime } of debits) {
    const day = byDate.get(date);
    if (day) day.credits[category][funding] = credits;
    if (category === 'byok') minutes += runtime;
  }
  return { days, byok: { minutes, textTokens: tokens[0]?.total ?? 0 } };
}

import type { Types } from 'mongoose';
import CreditReservation from '../models/CreditReservation.mongoose.js';
import BuilderRunRevision from '../models/BuilderRunRevision.mongoose.js';

export function platformCreditValueUsd(creditsUsed?: number, usdPerCredit?: number) {
  if (creditsUsed === undefined || !Number.isFinite(creditsUsed) || creditsUsed < 0 ||
      usdPerCredit === undefined || !Number.isFinite(usdPerCredit) || usdPerCredit <= 0) return;
  return creditsUsed * usdPerCredit;
}

export async function getSavedRunCreditValueUsd(projectId: Types.ObjectId, run: {
  _id: Types.ObjectId; requestId: string; creditsUsed?: number; platformCreditValueUsd?: number | null;
}) {
  // Older records can contain a paid-only value in creditValueUsd.
  if (run.platformCreditValueUsd !== undefined) return run.platformCreditValueUsd ?? undefined;
  if (!(typeof run.creditsUsed === 'number' && run.creditsUsed > 0)) return;

  // Only platform builds create a reservation. Its original rate also covers
  // image credits on that run, regardless of which grants paid the debits.
  const reservation = await CreditReservation.findOne({ projectId, requestId: run.requestId })
    .select('revenueUsdPerCredit').lean();
  const value = platformCreditValueUsd(run.creditsUsed, reservation?.revenueUsdPerCredit);
  if (value === undefined) return;
  const saved = await BuilderRunRevision.updateOne({ _id: run._id, platformCreditValueUsd: { $exists: false } },
    { $set: { platformCreditValueUsd: value } });
  if (saved.modifiedCount) return value;
  const current = await BuilderRunRevision.findById(run._id).select('platformCreditValueUsd').lean();
  return current?.platformCreditValueUsd ?? undefined;
}

import { AppDatabaseBinding } from "../../models/AppDatabase.mongoose.js";

export const DATABASE_IDLE_MS = 7 * 86_400_000;

// Coalesce frequent activity. Use the same one-minute margin when expiring a
// lease so rounding never suspends a project before seven full days of idle.
export async function touchDatabaseActivity(projectId: string, now = new Date()) {
  await AppDatabaseBinding.updateOne(
    {
      projectId, status: "ready",
      $or: [{ lastDatabaseAccessAt: { $exists: false } },
        { lastDatabaseAccessAt: { $lte: new Date(now.getTime() - 60_000) } }],
    },
    { $max: { lastDatabaseAccessAt: now } },
    { timestamps: false },
  );
}

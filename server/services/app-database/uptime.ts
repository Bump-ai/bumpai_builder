import type { PoolClient } from "pg";

// Owned by the control plane. Never project pre-instrumentation uptime from
// the age of a project or its last SQL statement.
export async function initializeDatabaseHours(client: PoolClient) {
  const { rows } = await client.query("SELECT to_regclass('bump_internal.online_periods') AS ledger");
  if (rows[0].ledger) return;
  await client.query(`CREATE TABLE bump_internal.online_periods (
    started_at timestamptz PRIMARY KEY DEFAULT clock_timestamp(), ended_at timestamptz);
    CREATE UNIQUE INDEX online_periods_current ON bump_internal.online_periods ((true)) WHERE ended_at IS NULL;
    INSERT INTO bump_internal.online_periods (started_at) SELECT clock_timestamp() FROM bump_internal.state WHERE NOT paused`);
}

export async function setDatabasePaused(client: PoolClient, paused: boolean) {
  await initializeDatabaseHours(client);
  await client.query("UPDATE bump_internal.state SET paused=$1", [paused]);
  if (paused) {
    await client.query("UPDATE bump_internal.online_periods SET ended_at=clock_timestamp() WHERE ended_at IS NULL");
  } else {
    await client.query("INSERT INTO bump_internal.online_periods DEFAULT VALUES ON CONFLICT DO NOTHING");
  }
  await client.query("DELETE FROM bump_internal.online_periods WHERE ended_at < now() - interval '31 days'");
}

export async function databaseOnlineHours(client: PoolClient, start: Date, end: Date): Promise<number | null> {
  const { rows } = await client.query("SELECT to_regclass('bump_internal.online_periods') AS ledger");
  if (!rows[0].ledger) return null;
  const result = await client.query(`SELECT coalesce(sum(extract(epoch FROM
    (least(coalesce(ended_at, $2), $2) - greatest(started_at, $1)))), 0) / 3600 AS hours
    FROM bump_internal.online_periods WHERE started_at < $2 AND (ended_at IS NULL OR ended_at > $1)`, [start, end]);
  return Number(result.rows[0].hours);
}

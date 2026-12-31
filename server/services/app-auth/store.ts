/** Native account repository. Preserves public identity/flow semantics across a fenced storage cutover. */
import { randomBytes, randomUUID } from "node:crypto";
import * as mongo from "../../models/AppAuth.mongoose.js";
import {
  AppAuthStorage,
  AppAuthLocator,
  AppDatabaseBinding,
} from "../../models/AppDatabase.mongoose.js";
import {
  AppDatabaseError,
  databaseConfigured,
  quoteIdentifier as q,
} from "../app-database/config.js";
import { withProjectTransaction } from "../app-database/postgres.js";
import { touchDatabaseActivity } from "../app-database/activity.js";
type Kind = "users" | "settings" | "sessions" | "requests";
const originals: Record<Kind, any> = {
  users: mongo.AppUser,
  settings: mongo.AppAuthSettings,
  sessions: mongo.AppSession,
  requests: mongo.AppAuthRequest,
};
const secretFields = new Set([
  "passwordHash",
  "otpHash",
  "googleSubject",
  "bumpSubject",
  "appleSubject",
  "microsoftSubject",
  "verifier",
  "nonce",
]);
const plain = (value: any): any =>
  JSON.parse(JSON.stringify(value?.toObject ? value.toObject() : value));
async function gate(projectId: string) {
  try {
    await AppAuthStorage.updateOne(
      { projectId },
      { $setOnInsert: { storage: "mongo", migrating: false, leases: [] } },
      { upsert: true },
    );
  } catch (error: any) {
    if (error.code !== 11000) throw error;
  }
}
async function routeProject(kind: Kind, filter: any): Promise<string | null> {
  if (filter.projectId) return String(filter.projectId);
  const key = filter.tokenHash
    ? `${kind}:token:${filter.tokenHash}`
    : filter._id
      ? `${kind}:id:${filter._id}`
      : null;
  if (!key) throw new Error("Account operations must be project-scoped.");
  const locator = databaseConfigured()
    ? await AppAuthLocator.findOne({ key }).lean()
    : null;
  if (locator) return locator.projectId;
  const legacy = await originals[kind]
    .findOne(filter)
    .select("projectId")
    .maxTimeMS(5000)
    .lean();
  return legacy ? String(legacy.projectId) : null;
}
async function operation<T>(
  projectId: string,
  action: (storage: string) => Promise<T>,
) {
  if (!databaseConfigured()) return action("mongo");
  await gate(projectId);
  const id = randomUUID();
  const selected = await AppAuthStorage.findOneAndUpdate(
    { projectId, migrating: false },
    { $push: { leases: { id, expiresAt: new Date(Date.now() + 30_000) } } },
    { returnDocument: "after" },
  ).lean();
  if (!selected)
    throw new AppDatabaseError(
      "App accounts are being migrated. Try again shortly.",
      "APP_AUTH_MIGRATING",
      503,
    );
  try {
    if (
      selected.storage === "postgres" &&
      (await AppDatabaseBinding.findOne({ projectId, status: "paused" }).lean())
    )
      throw new AppDatabaseError(
        "This app backend is paused.",
        "APP_DATABASE_PAUSED",
        503,
      );
    if (selected.storage === "postgres") await touchDatabaseActivity(projectId);
    return await action(selected.storage);
  } finally {
    await AppAuthStorage.updateOne(
      { projectId },
      { $pull: { leases: { id } } },
    );
  }
}
function condition(filter: any, params: unknown[]): string {
  const bind = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  return (
    Object.entries(filter)
      .map(([key, value]: [string, any]) => {
        if (key === "projectId") return "true";
        if (key === "$or")
          return `(${value.map((entry: any) => condition(entry, params)).join(" OR ")})`;
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key))
          throw new Error("Unsupported account filter.");
        if (key === "methods" && typeof value === "string")
          return `(data->'methods') @> ${bind(JSON.stringify([value]))}::jsonb`;
        const field = key === "_id" ? "id" : `(data->>${bind(key)})`;
        if (value === null) return `${field} IS NULL`;
        if (
          value &&
          typeof value === "object" &&
          !(value instanceof Date) &&
          !value._bsontype
        ) {
          if ("$exists" in value)
            return `${field} IS ${value.$exists ? "NOT " : ""}NULL`;
          if ("$gt" in value)
            return `${field}>${bind(value.$gt instanceof Date ? value.$gt.toISOString() : String(value.$gt))}`;
          if ("$gte" in value)
            return `${field}>=${bind(value.$gte instanceof Date ? value.$gte.toISOString() : String(value.$gte))}`;
          if ("$ne" in value)
            return `${field} IS DISTINCT FROM ${bind(String(value.$ne))}`;
          if ("$in" in value)
            return `${field}=ANY(${bind(value.$in.map(String))}::text[])`;
          if ("$regex" in value) return `${field} ~* ${bind(value.$regex)}`;
          throw new Error("Unsupported account filter.");
        }
        return `${field}=${bind(value instanceof Date ? value.toISOString() : String(value))}`;
      })
      .join(" AND ") || "true"
  );
}
function hydrate(kind: Kind, value: any, selection = "", lean = false): any {
  if (!value) return null;
  const full = plain(value),
    visible = { ...full };
  for (const key of secretFields)
    if (!selection.split(/\s+/).includes(`+${key}`)) delete visible[key];
  for (const key of Object.keys(visible))
    if (/(At|expiresAt)$/.test(key) && visible[key])
      visible[key] = new Date(visible[key]);
  if (lean) return visible;
  const snapshot = plain(visible);
  Object.defineProperty(visible, "save", {
    enumerable: false,
    value: async () => {
      const changed = Object.fromEntries(
        Object.entries(plain(visible)).filter(
          ([key, item]) =>
            !["_id", "projectId", "__v", "createdAt", "updatedAt"].includes(
              key,
            ) && JSON.stringify(item) !== JSON.stringify(snapshot[key]),
        ),
      );
      if (Object.keys(changed).length)
        await model(kind).updateOne(
          { projectId: full.projectId, _id: full._id },
          { $set: changed },
        );
      return visible;
    },
  });
  return visible;
}
class AccountQuery implements PromiseLike<any> {
  private selection = "";
  private isLean = false;
  private sorting: any;
  private offset = 0;
  private count = 10000;
  constructor(
    private kind: Kind,
    private filter: any,
    private action:
      | "find"
      | "findOne"
      | "deleteOne"
      | "deleteMany"
      | "findOneAndDelete"
      | "updateOne"
      | "findOneAndUpdate"
      | "count",
    private update?: any,
    private options?: any,
  ) {}
  select(value: string) {
    this.selection = value;
    return this;
  }
  lean() {
    this.isLean = true;
    return this;
  }
  sort(value: any) {
    this.sorting = value;
    return this;
  }
  skip(value: number) {
    this.offset = value;
    return this;
  }
  limit(value: number) {
    this.count = value;
    return this;
  }
  async exec() {
    const projectId = await routeProject(this.kind, this.filter);
    if (!projectId)
      return this.action === "find" ? [] : this.action === "count" ? 0 : null;
    return operation(projectId, async (storage) => {
      if (storage === "mongo") {
        const method = this.action === "count" ? "countDocuments" : this.action;
        let query = originals[this.kind]
          [method]({ ...this.filter, projectId }, this.update, this.options)
          .maxTimeMS(5000);
        if (
          ["find", "findOne", "findOneAndDelete", "findOneAndUpdate"].includes(
            this.action,
          )
        ) {
          query = query.select(
            [...secretFields].map((key) => `+${key}`).join(" "),
          );
          if (this.sorting) query = query.sort(this.sorting);
          if (this.action === "find")
            query = query.skip(this.offset).limit(this.count);
          const result = await query.lean();
          return Array.isArray(result)
            ? result.map((item) =>
                hydrate(this.kind, item, this.selection, this.isLean),
              )
            : hydrate(this.kind, result, this.selection, this.isLean);
        }
        return query;
      }
      return withProjectTransaction(projectId, "auth", async (client) => {
        const table = `auth.${q(this.kind)}`,
          params: unknown[] = [],
          where = condition(this.filter, params);
        if (this.action === "count")
          return Number(
            (
              await client.query(
                `SELECT count(*) AS count FROM ${table} WHERE ${where}`,
                params,
              )
            ).rows[0].count,
          );
        if (
          ["deleteOne", "deleteMany", "findOneAndDelete"].includes(this.action)
        ) {
          const result = await client.query(
            `DELETE FROM ${table} WHERE id IN (SELECT id FROM ${table} WHERE ${where}${this.action === "deleteMany" ? "" : " LIMIT 1"} FOR UPDATE) RETURNING id,data`,
            params,
          );
          return this.action === "findOneAndDelete"
            ? hydrate(
                this.kind,
                result.rows[0]?.data,
                this.selection,
                this.isLean,
              )
            : { deletedCount: result.rowCount };
        }
        if (["updateOne", "findOneAndUpdate"].includes(this.action)) {
          if (!this.update) throw new Error("Unsupported account update.");
          const update = Object.keys(this.update).every(
            (key) => !key.startsWith("$"),
          )
            ? { $set: this.update }
            : this.update;
          if (
            Object.keys(update).some(
              (key) => !["$set", "$setOnInsert"].includes(key),
            )
          )
            throw new Error("Unsupported account update.");
          const result = await client.query(
            `SELECT id,data FROM ${table} WHERE ${where} LIMIT 1 FOR UPDATE`,
            params,
          );
          let data = result.rows[0]?.data;
          if (!data && !this.options?.upsert)
            return this.action === "findOneAndUpdate"
              ? null
              : { matchedCount: 0 };
          const created = !data;
          data = {
            ...(data || {
              _id:
                this.kind === "settings"
                  ? projectId
                  : randomBytes(12).toString("hex"),
              projectId,
              createdAt: new Date(),
            }),
            ...(created ? update.$setOnInsert : {}),
            ...update.$set,
            updatedAt: new Date(),
          };
          await client.query(
            `INSERT INTO ${table}(id,data) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=now()`,
            [String(data._id), data],
          );
          return this.action === "findOneAndUpdate"
            ? hydrate(this.kind, data, this.selection, this.isLean)
            : { matchedCount: created ? 0 : 1, upsertedCount: created ? 1 : 0 };
        }
        const order = this.sorting
          ? Object.entries(this.sorting)
              .map(([key, direction]) => {
                if (!["createdAt", "_id"].includes(key))
                  throw new Error("Unsupported account ordering.");
                return `${key === "_id" ? "id" : "data->>'createdAt'"} ${direction === -1 ? "DESC" : "ASC"}`;
              })
              .join(",")
          : "id";
        const result = await client.query(
          `SELECT data FROM ${table} WHERE ${where} ORDER BY ${order} LIMIT $${params.push(this.action === "findOne" ? 1 : Math.min(this.count, 10000))} OFFSET $${params.push(this.offset)}`,
          params,
        );
        return this.action === "findOne"
          ? hydrate(
              this.kind,
              result.rows[0]?.data,
              this.selection,
              this.isLean,
            )
          : result.rows.map((row) =>
              hydrate(this.kind, row.data, this.selection, this.isLean),
            );
      });
    });
  }
  then<TResult1 = any, TResult2 = never>(
    yes?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
    no?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.exec().then(yes, no);
  }
}
function model(kind: Kind): any {
  return {
    init: () => originals[kind].init(),
    ...Object.fromEntries(
      [
        "find",
        "findOne",
        "deleteOne",
        "deleteMany",
        "findOneAndDelete",
        "updateOne",
        "findOneAndUpdate",
      ].map((action) => [
        action,
        (filter: any, update?: any, options?: any) =>
          new AccountQuery(kind, filter, action as any, update, options),
      ]),
    ),
    countDocuments: (filter: any) => new AccountQuery(kind, filter, "count"),
    create: async (value: any) => {
      const projectId = String(value.projectId);
      return operation(projectId, async (storage) => {
        if (storage === "mongo")
          return hydrate(
            kind,
            await originals[kind].create(value),
            [...secretFields].map((key) => `+${key}`).join(" "),
          );
        const data = {
          methods: [],
          name: "",
          signupEnabled: true,
          ...plain(value),
          _id: value._id
            ? String(value._id)
            : kind === "settings"
              ? projectId
              : randomBytes(12).toString("hex"),
          projectId,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        if (kind === "sessions" || kind === "requests") {
          for (const key of [
            `${kind}:id:${data._id}`,
            `${kind}:token:${data.tokenHash}`,
          ])
            await AppAuthLocator.updateOne(
              { key },
              { $set: { projectId, expiresAt: data.expiresAt } },
              { upsert: true },
            );
        }
        try {
          await withProjectTransaction(projectId, "auth", (client) =>
            client.query(`INSERT INTO auth.${q(kind)}(id,data) VALUES($1,$2)`, [
              data._id,
              data,
            ]),
          );
        } catch (error: any) {
          if (error.code === "23505") error.code = 11000;
          throw error;
        }
        return hydrate(
          kind,
          data,
          [...secretFields].map((key) => `+${key}`).join(" "),
        );
      });
    },
    aggregate: async (pipeline: any[]) => {
      if (
        kind !== "users" ||
        pipeline.length !== 2 ||
        !pipeline[0].$match?.projectId ||
        !pipeline[1].$group
      )
        throw new Error("Unsupported account aggregation.");
      const projectId = String(pipeline[0].$match.projectId);
      return operation(projectId, async (storage) =>
        storage === "mongo"
          ? originals[kind].aggregate(pipeline).option({ maxTimeMS: 5000 })
          : withProjectTransaction(
              projectId,
              "auth",
              async (client) => {
                const params: unknown[] = [];
                const where = condition(pipeline[0].$match, params);
                return (
                  await client.query(
                    `SELECT left(data->>'createdAt',10) AS _id,count(*)::int AS count FROM auth.users WHERE ${where} GROUP BY 1`,
                    params,
                  )
                ).rows;
              },
              undefined,
              true,
            ),
      );
    },
  };
}
export const AppUser = model("users"),
  AppSession = model("sessions"),
  AppAuthRequest = model("requests"),
  AppAuthSettings = model("settings");
export const AppDevMail = mongo.AppDevMail;
/** Guest identities require project PostgreSQL; no placeholder email or shared nullable legacy index. */
export async function createNativeGuest(projectId: string) {
  return operation(projectId, async (storage) => {
    if (storage !== "postgres")
      throw new AppDatabaseError(
        "Set up Bump AI Database before enabling guests.",
        "APP_DATABASE_NOT_READY",
        409,
      );
    return withProjectTransaction(projectId, "auth", async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [`guest-quota:${projectId}`],
      );
      if (
        Number(
          (
            await client.query(
              "SELECT count(*) FROM auth.users WHERE data->>'isAnonymous'='true'",
            )
          ).rows[0].count,
        ) >= 1000
      )
        throw new AppDatabaseError(
          "This project has reached its quota of 1,000 guest accounts.",
          "APP_AUTH_GUEST_QUOTA",
          409,
        );
      const data = {
        _id: randomBytes(12).toString("hex"),
        projectId,
        isAnonymous: true,
        credentialRevision: 0,
        name: "",
        methods: ["anonymous"],
        guestExpiresAt: new Date(Date.now() + 30 * 86400000),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      await client.query("INSERT INTO auth.users(id,data) VALUES($1,$2)", [
        data._id,
        data,
      ]);
      return hydrate("users", data);
    });
  });
}

export async function migrateAppAccounts(projectId: string) {
  await gate(projectId);
  const current = await AppAuthStorage.findOne({ projectId }).lean();
  if (current?.storage === "postgres") return;
  const locked = await AppAuthStorage.findOneAndUpdate(
    {
      projectId,
      migrating: false,
      leases: { $not: { $elemMatch: { expiresAt: { $gt: new Date() } } } },
    },
    { $set: { migrating: true } },
    { returnDocument: "after" },
  );
  if (!locked)
    throw new AppDatabaseError(
      "App account requests are active. Retry backend setup shortly.",
      "APP_AUTH_BUSY",
      409,
    );
  let switched = false;
  try {
    for (const kind of ["users", "settings", "sessions", "requests"] as const) {
      const records = await originals[kind]
        .find({ projectId })
        .select([...secretFields].map((key) => `+${key}`).join(" "))
        .maxTimeMS(10000)
        .lean();
      await withProjectTransaction(projectId, "auth", async (client) => {
        // Retrying a failed migration starts from the authoritative fenced Mongo snapshot.
        await client.query(`DELETE FROM auth.${q(kind)}`);
        for (const record of records) {
          const data = plain(record);
          await client.query(
            `INSERT INTO auth.${q(kind)}(id,data) VALUES($1,$2)`,
            [String(data._id), data],
          );
          if (kind === "requests" || kind === "sessions")
            for (const key of [
              `${kind}:id:${data._id}`,
              `${kind}:token:${data.tokenHash}`,
            ])
              await AppAuthLocator.updateOne(
                { key },
                { $set: { projectId, expiresAt: data.expiresAt } },
                { upsert: true },
              );
        }
        const count = Number(
          (await client.query(`SELECT count(*) AS count FROM auth.${q(kind)}`))
            .rows[0].count,
        );
        if (count !== records.length)
          throw new Error("Account migration count mismatch.");
      });
    }
    await AppAuthStorage.updateOne(
      { projectId, migrating: true },
      {
        $set: { storage: "postgres", migrating: false },
        $pull: { leases: { expiresAt: { $lte: new Date() } } },
      },
    );
    switched = true;
    await AppDatabaseBinding.updateOne(
      { projectId },
      { $set: { authStorage: "postgres" } },
    );
  } finally {
    if (!switched)
      await AppAuthStorage.updateOne(
        { projectId, storage: "mongo" },
        { $set: { migrating: false } },
      );
  }
}

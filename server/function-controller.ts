import express from "express";
import { randomUUID, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { KubeConfig, CoreV1Api, BatchV1Api } from "@kubernetes/client-node";
import { connectDB, closeDB } from "./services/db.js";
import { AppFunctionExecution } from "./models/AppFunctionExecution.mongoose.js";
import { tokenHash } from "./services/app-auth/policy.js";
import { buildFunctionJob } from "./services/app-functions/job-spec.js";
import { kubernetesRequestOptions } from "./services/runners/RunnerRequestContext.js";
import { kubernetesStatusCode } from "./services/runners/RunnerKubernetesClient.js";
async function main() {
  const environment = process.env.BUMPAI_ENVIRONMENT,
    image = process.env.BUMP_FUNCTION_IMAGE;
  if (!["dev", "prod"].includes(environment || "") || !image)
    throw new Error(
      "Select an explicit function-controller environment and immutable runtime image.",
    );
  const env = environment as "dev" | "prod",
    namespace = `bumpai-functions-${env}`,
    identity = randomUUID();
  console.info("[FunctionController] Resolving the internal broker.");
  const brokerIp = (
    await lookup("bumpai-function-broker.bumpai-platform.svc.cluster.local", {
      family: 4,
    })
  ).address;
  buildFunctionJob({ id: randomUUID(), environment: env, image, brokerIp });
  const config = new KubeConfig();
  config.loadFromCluster();
  const core = config.makeApiClient(CoreV1Api),
    batch = config.makeApiClient(BatchV1Api);
  console.info("[FunctionController] Connecting to the execution ledger.");
  await connectDB();
  console.info("[FunctionController] Verifying execution indexes.");
  await AppFunctionExecution.init();
  let stopped = false,
    running = false,
    lastTick = Date.now();
  const owned = (resource: any, id: string) => {
    if (
      resource?.metadata?.labels?.["app.kubernetes.io/managed-by"] !==
        "bumpai-function-controller" ||
      resource?.metadata?.labels?.["builder.example.org/function-invocation"] !== id
    )
      throw new Error("Function resource ownership mismatch.");
  };
  const remove = async (name: string, id: string) => {
    for (const kind of ["job", "secret"])
      try {
        if (kind === "job") {
          const resource = await batch.readNamespacedJob(
            { namespace, name },
            kubernetesRequestOptions(),
          );
          owned(resource, id);
          await batch.deleteNamespacedJob(
            {
              namespace,
              name,
              propagationPolicy: "Background",
              gracePeriodSeconds: 0,
            },
            kubernetesRequestOptions(),
          );
        } else {
          const resource = await core.readNamespacedSecret(
            { namespace, name },
            kubernetesRequestOptions(),
          );
          owned(resource, id);
          await core.deleteNamespacedSecret(
            { namespace, name },
            kubernetesRequestOptions(),
          );
        }
      } catch (error) {
        if (kubernetesStatusCode(error) !== 404) throw error;
      }
  };
  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const now = new Date();
      const claim = async (status: string[]) =>
        AppFunctionExecution.findOneAndUpdate(
          {
            environment: env,
            status: { $in: status },
            $or: [
              { claimOwner: identity },
              { claimUntil: { $exists: false } },
              { claimUntil: { $lte: now } },
            ],
          },
          {
            $set: {
              claimOwner: identity,
              claimUntil: new Date(Date.now() + 30_000),
            },
          },
          { sort: { createdAt: 1 }, returnDocument: "after" },
        ).lean();
      const execution =
        (await claim(["queued", "provisioning"])) || (await claim(["running"]));
      if (execution) {
        const name = `fn-${execution.id}`;
        try {
          if (new Date(execution.deadlineAt).getTime() <= Date.now()) {
            await AppFunctionExecution.updateOne(
              {
                _id: execution._id,
                status: { $in: ["queued", "provisioning", "running"] },
              },
              { $set: { status: "failed", errorCode: "APP_FUNCTION_TIMEOUT" } },
            );
            await remove(name, execution.id);
          } else {
            let job: any;
            try {
              job = await batch.readNamespacedJob(
                { namespace, name },
                kubernetesRequestOptions(),
              );
              owned(job, execution.id);
            } catch (error) {
              if (kubernetesStatusCode(error) !== 404) throw error;
            }
            if (!job) {
              await AppFunctionExecution.updateOne(
                {
                  _id: execution._id,
                  status: { $in: ["queued", "provisioning", "running"] },
                },
                { $set: { status: "provisioning" } },
              );
              let secret: any;
              try {
                secret = await core.readNamespacedSecret(
                  { namespace, name },
                  kubernetesRequestOptions(),
                );
                owned(secret, execution.id);
              } catch (error) {
                if (kubernetesStatusCode(error) !== 404) throw error;
                const token = randomBytes(32).toString("base64url");
                const spec = buildFunctionJob({
                  id: execution.id,
                  environment: env,
                  image,
                  brokerIp,
                });
                secret = await core.createNamespacedSecret(
                  {
                    namespace,
                    body: {
                      apiVersion: "v1",
                      kind: "Secret",
                      metadata: spec.metadata,
                      immutable: true,
                      type: "Opaque",
                      data: {
                        capability: Buffer.from(token).toString("base64"),
                      },
                    },
                  },
                  kubernetesRequestOptions(),
                );
              }
              const token = Buffer.from(
                secret.data?.capability || "",
                "base64",
              ).toString("utf8");
              if (!/^[\w-]{43}$/.test(token))
                throw new Error("Invalid function capability secret.");
              const changed = await AppFunctionExecution.updateOne(
                {
                  _id: execution._id,
                  claimOwner: identity,
                  status: "provisioning",
                  deadlineAt: { $gt: new Date() },
                },
                { $set: { secretHash: tokenHash(token), status: "running" } },
              );
              if (changed.modifiedCount === 1) {
                job = await batch.createNamespacedJob(
                  {
                    namespace,
                    body: buildFunctionJob({
                      id: execution.id,
                      environment: env,
                      image,
                      brokerIp,
                    }) as any,
                  },
                  kubernetesRequestOptions(),
                );
                if (job.metadata?.uid) {
                  secret.metadata.ownerReferences = [
                    {
                      apiVersion: "batch/v1",
                      kind: "Job",
                      name,
                      uid: job.metadata.uid,
                      controller: true,
                      blockOwnerDeletion: false,
                    },
                  ];
                  await core.replaceNamespacedSecret(
                    { namespace, name, body: secret },
                    kubernetesRequestOptions(),
                  );
                }
              }
            } else if (job.status?.failed || job.status?.succeeded) {
              const status = await AppFunctionExecution.findById(
                execution._id,
              ).lean();
              if (status?.status === "running")
                await AppFunctionExecution.updateOne(
                  { _id: execution._id, status: "running" },
                  {
                    $set: {
                      status: "failed",
                      errorCode: "APP_FUNCTION_EXITED",
                    },
                  },
                );
            }
          }
        } catch {
          await AppFunctionExecution.updateOne(
            {
              _id: execution._id,
              status: { $in: ["queued", "provisioning", "running"] },
            },
            {
              $set: {
                status: "failed",
                errorCode: "APP_FUNCTION_RUNTIME_UNAVAILABLE",
              },
            },
          );
        } finally {
          await AppFunctionExecution.updateOne(
            { _id: execution._id, claimOwner: identity },
            { $unset: { claimOwner: 1, claimUntil: 1 } },
          );
        }
      }
      // Reclaim orphan capabilities, including an interrupted Secret-before-Job creation.
      const secrets = await core.listNamespacedSecret(
        {
          namespace,
          labelSelector:
            "app.kubernetes.io/managed-by=bumpai-function-controller",
        },
        kubernetesRequestOptions(),
      );
      for (const secret of secrets.items.slice(0, 32)) {
        const id = secret.metadata?.labels?.["builder.example.org/function-invocation"];
        if (
          !id ||
          Date.now() -
            new Date(secret.metadata?.creationTimestamp || 0).getTime() <
            90_000
        )
          continue;
        const live = await AppFunctionExecution.exists({
          id,
          environment: env,
          status: { $in: ["queued", "provisioning", "running"] },
          deadlineAt: { $gt: new Date() },
        });
        if (!live) await remove(secret.metadata!.name!, id);
      }
      lastTick = Date.now();
    } catch {
      console.error(
        "[FunctionController] Reconciliation failed; bounded jobs and capabilities retain their deadlines.",
      );
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 1000);
  void tick();
  const app = express();
  app.get("/healthz", (_req, res) =>
    res
      .status(Date.now() - lastTick < 45_000 ? 200 : 503)
      .json({ status: Date.now() - lastTick < 45_000 ? "ok" : "stalled" }),
  );
  const server = app.listen(3030, () =>
    console.info("[FunctionController] Internal health server is ready."),
  );
  const stop = async () => {
    stopped = true;
    clearInterval(timer);
    server.close();
    await closeDB();
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop());
  process.on("SIGINT", () => void stop());
}
main().catch(() => {
  console.error("[FunctionController] Startup failed.");
  process.exit(1);
});

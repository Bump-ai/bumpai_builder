import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildFunctionJob } from "../services/app-functions/job-spec.js";
test("cloud functions use a dedicated immutable image, one disposable gVisor pod and no platform identity", () => {
  const id = randomUUID(),
    image = `us-central1-docker.pkg.dev/test-project/test-repo/bumpai-functions@sha256:${"a".repeat(64)}`;
  const job = buildFunctionJob({
      id,
      image,
      environment: "dev",
      brokerIp: "10.24.0.50",
    }),
    pod = job.spec.template.spec,
    container = pod.containers[0];
  assert.equal(job.metadata.namespace, "bumpai-functions-dev");
  assert.equal(pod.runtimeClassName, "gvisor");
  assert.equal(pod.automountServiceAccountToken, false);
  assert.equal(pod.enableServiceLinks, false);
  assert.equal(pod.dnsPolicy, "None");
  assert.deepEqual(pod.dnsConfig.nameservers, ["127.0.0.1"]);
  assert.equal(container.securityContext.readOnlyRootFilesystem, true);
  assert.deepEqual(container.securityContext.capabilities.drop, ["ALL"]);
  assert.equal(job.spec.backoffLimit, 0);
  assert.equal(job.spec.activeDeadlineSeconds, 50);
  assert.ok(!JSON.stringify(job).includes("app-secrets"));
  assert.equal(container.env.length, 4);
  assert.equal(
    container.env.find((value) => value.name === "BUMP_FUNCTION_BROKER")?.value,
    "http://10.24.0.50:3031/api/app-function-runtime",
  );
  for (const brokerIp of [
    "8.8.8.8",
    "172.1.1.1",
    "192.1.1.1",
    "10.0.0.999",
    "broker.example.test",
  ])
    assert.throws(() =>
      buildFunctionJob({ id, image, environment: "dev", brokerIp }),
    );
  assert.throws(() =>
    buildFunctionJob({
      id,
      environment: "dev",
      image: image.replace(/@sha256:.+/, ":latest"),
      brokerIp: "10.24.0.50",
    }),
  );
  assert.throws(() =>
    buildFunctionJob({
      id: "wrong",
      environment: "dev",
      image,
      brokerIp: "10.24.0.50",
    }),
  );
});

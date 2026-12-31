import { isIP } from "node:net";
export interface FunctionJobSpec {
  id: string;
  environment: "dev" | "prod";
  image: string;
  brokerIp: string;
}
export function buildFunctionJob(input: FunctionJobSpec) {
  const address = String(input.brokerIp || "")
    .split(".")
    .map(Number);
  const privateBroker =
    isIP(input.brokerIp || "") === 4 &&
    (address[0] === 10 ||
      (address[0] === 172 && address[1] >= 16 && address[1] <= 31) ||
      (address[0] === 192 && address[1] === 168));
  if (
    !/^[a-f0-9-]{36}$/.test(input.id) ||
    !["dev", "prod"].includes(input.environment) ||
    !privateBroker ||
    !/^us-central1-docker\.pkg\.dev\/[a-z0-9-]+\/[a-z0-9-]+\/bumpai-functions@sha256:[a-f0-9]{64}$/.test(
      input.image,
    )
  )
    throw new Error(
      "Function jobs require an explicit environment, invocation UUID and immutable dedicated runtime image.",
    );
  const name = `fn-${input.id}`,
    namespace = `bumpai-functions-${input.environment}`;
  const labels = {
    "app.kubernetes.io/name": "bumpai-function",
    "app.kubernetes.io/managed-by": "bumpai-function-controller",
    "builder.example.org/function-invocation": input.id,
    "builder.example.org/environment": input.environment,
  };
  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { name, namespace, labels },
    spec: {
      backoffLimit: 0,
      activeDeadlineSeconds: 50,
      ttlSecondsAfterFinished: 120,
      template: {
        metadata: { labels },
        spec: {
          restartPolicy: "Never",
          serviceAccountName: "bumpai-function-untrusted",
          automountServiceAccountToken: false,
          enableServiceLinks: false,
          dnsPolicy: "None",
          dnsConfig: { nameservers: ["127.0.0.1"] },
          runtimeClassName: "gvisor",
          nodeSelector: { "bumpai-runner-class": "stable" },
          tolerations: [
            {
              key: "bumpai-runner",
              operator: "Equal",
              value: "true",
              effect: "NoSchedule",
            },
          ],
          securityContext: {
            runAsNonRoot: true,
            runAsUser: 1000,
            fsGroup: 1000,
            seccompProfile: { type: "RuntimeDefault" },
          },
          containers: [
            {
              name: "function",
              image: input.image,
              imagePullPolicy: "IfNotPresent",
              command: ["node", "/runtime/cloud-bridge.mjs"],
              env: [
                { name: "NODE_ENV", value: "production" },
                { name: "BUMP_FUNCTION_INVOCATION", value: input.id },
                {
                  name: "BUMP_FUNCTION_BROKER",
                  value: `http://${input.brokerIp}:3031/api/app-function-runtime`,
                },
                {
                  name: "BUMP_FUNCTION_CAPABILITY",
                  valueFrom: { secretKeyRef: { name, key: "capability" } },
                },
              ],
              resources: {
                requests: { cpu: "100m", memory: "64Mi" },
                limits: {
                  cpu: "250m",
                  memory: "128Mi",
                  "ephemeral-storage": "64Mi",
                },
              },
              securityContext: {
                allowPrivilegeEscalation: false,
                readOnlyRootFilesystem: true,
                capabilities: { drop: ["ALL"] },
              },
              volumeMounts: [{ name: "scratch", mountPath: "/tmp" }],
            },
          ],
          volumes: [
            {
              name: "scratch",
              emptyDir: { medium: "Memory", sizeLimit: "16Mi" },
            },
          ],
        },
      },
    },
  };
}

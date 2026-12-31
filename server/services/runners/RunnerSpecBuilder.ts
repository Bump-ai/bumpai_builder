import { createPublicKey } from 'node:crypto';

export interface RunnerSpecInput {
  runnerId: string;
  namespace: string;
  serviceName: string;
  secretName: string;
  imageRepository: string;
  imageDigest: string;
  templateVersion: string;
  templateDigest: string;
  agentVersion: string;
  leaseVersion: number;
  environment: 'dev' | 'prod';
  projectId?: string;
  restoreBucket: string;
  poolClass: 'stable' | 'burst';
  gatewayPublicKey: string;
}

const DIGEST = /^sha256:[a-f\d]{64}$/i;
const DNS_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

export function buildRunnerSecret(input: RunnerSpecInput, credential: string): Record<string, any> {
  if (!credential) throw new Error('Runner control credential is required');
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: {
      name: input.secretName,
      namespace: input.namespace,
      labels: { 'app.kubernetes.io/managed-by': 'bumpai-runner-controller', 'builder.example.org/runner-id': input.runnerId }
    },
    immutable: false,
    type: 'Opaque',
    data: { 'agent-secret': Buffer.from(credential, 'utf8').toString('base64') }
  };
}

export function buildRunnerService(input: RunnerSpecInput): Record<string, any> {
  if (!DIGEST.test(input.imageDigest) || !DIGEST.test(input.templateDigest)) {
    throw new Error('Runner image and template must use immutable sha256 digests');
  }
  if (!DNS_LABEL.test(input.serviceName) || !DNS_LABEL.test(input.namespace)) {
    throw new Error('Runner service and namespace must be DNS labels');
  }
  if (!input.imageRepository || input.imageRepository.includes('@') || input.imageRepository.endsWith(':latest')) {
    throw new Error('Runner image repository must not contain a tag or digest');
  }
  try {
    const gatewayKey = createPublicKey({ key: Buffer.from(input.gatewayPublicKey, 'base64'), format: 'der', type: 'spki' });
    if (gatewayKey.asymmetricKeyType !== 'ed25519') throw new Error('wrong key type');
  } catch {
    throw new Error('Runner gateway public key must be an Ed25519 base64 SPKI value');
  }

  const labels = {
    'app.kubernetes.io/name': 'bumpai-runner',
    'app.kubernetes.io/managed-by': 'bumpai-runner-controller',
    'bumpai-runner': 'true',
    'builder.example.org/runner-id': input.runnerId,
    'builder.example.org/environment': input.environment,
    'builder.example.org/pool-class': input.poolClass
  };
  const runnerEnv = [
    { name: 'NODE_ENV', value: 'production' },
    { name: 'HOME', value: '/app' },
    { name: 'TMPDIR', value: '/tmp' },
    { name: 'npm_config_cache', value: '/tmp/npm-cache' },
    { name: 'AGENT_INTERNAL_PORT', value: '3001' },
    { name: 'AGENT_TRUSTED_GATEWAY', value: 'loopback-v1' },
    { name: 'AGENT_GATEWAY_PUBLIC_KEY', value: input.gatewayPublicKey },
    { name: 'RUNNER_ID', value: input.runnerId },
    { name: 'RUNNER_LEASE_VERSION', value: String(input.leaseVersion) },
    { name: 'RUNNER_IMAGE_DIGEST', value: input.imageDigest },
    { name: 'RUNNER_TEMPLATE_VERSION', value: input.templateVersion },
    { name: 'RUNNER_TEMPLATE_DIGEST', value: input.templateDigest },
    { name: 'AGENT_VERSION', value: input.agentVersion },
    { name: 'RUNNER_RESTORE_BUCKET', value: input.restoreBucket }
  ];
  if (input.projectId) runnerEnv.push({ name: 'RUNNER_PROJECT_ID', value: input.projectId });

  const gatewayEnv = [
    { name: 'NODE_ENV', value: 'production' },
    { name: 'AGENT_INTERNAL_PORT', value: '3001' },
    { name: 'AGENT_SECRET_FILE', value: '/var/run/secrets/bumpai/agent-secret' },
    { name: 'RUNNER_ID', value: input.runnerId },
    { name: 'RUNNER_LEASE_VERSION', value: String(input.leaseVersion) }
  ];

  return {
    apiVersion: 'serving.knative.dev/v1',
    kind: 'Service',
    metadata: { name: input.serviceName, namespace: input.namespace, labels },
    spec: {
      template: {
        metadata: {
          labels,
          annotations: {
            // A live revision owns a leased filesystem. The controller drains it
            // after work and the idle grace period, then removes the revision.
            'cluster-autoscaler.kubernetes.io/safe-to-evict': 'false',
            'autoscaling.knative.dev/min-scale': '1',
            'autoscaling.knative.dev/max-scale': '1',
            'autoscaling.knative.dev/target': '1',
            'queue.sidecar.serving.knative.dev/cpu-resource-request': '25m',
            'queue.sidecar.serving.knative.dev/cpu-resource-limit': '100m',
            'queue.sidecar.serving.knative.dev/memory-resource-request': '64Mi',
            'queue.sidecar.serving.knative.dev/memory-resource-limit': '128Mi',
            'queue.sidecar.serving.knative.dev/ephemeral-storage-resource-request': '64Mi',
            'queue.sidecar.serving.knative.dev/ephemeral-storage-resource-limit': '128Mi',
            'builder.example.org/lease-version': String(input.leaseVersion)
          }
        },
        spec: {
          // The agent performs several cheap control-plane requests together
          // (route-source reads, file-tree refreshes, and HMR checks). Keeping
          // this at one makes Knative reject the siblings with 503 even though
          // heavyweight build work is separately protected by the distributed
          // runner semaphore.
          containerConcurrency: 10,
          // HMR upgrades are long-lived. The response-start timer does not see
          // writes on a hijacked WebSocket and otherwise kills it at 5 minutes.
          // RunnerIdlePolicy independently drains inactive projects after 30m.
          timeoutSeconds: 86400,
          responseStartTimeoutSeconds: 0,
          idleTimeoutSeconds: 0,
          serviceAccountName: 'bumpai-runner-untrusted',
          priorityClassName: 'bumpai-runner',
          automountServiceAccountToken: false,
          runtimeClassName: 'gvisor',
          dnsPolicy: 'None',
          dnsConfig: {
            nameservers: ['8.8.8.8', '8.8.4.4'],
            options: [{ name: 'ndots', value: '1' }]
          },
          nodeSelector: { 'bumpai-runner-class': input.poolClass },
          tolerations: [{ key: 'bumpai-runner', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
          topologySpreadConstraints: [{
            maxSkew: 1,
            topologyKey: 'kubernetes.io/hostname',
            whenUnsatisfiable: 'ScheduleAnyway',
            labelSelector: { matchLabels: { 'bumpai-runner': 'true' } }
          }],
          securityContext: {
            fsGroup: 1000,
            seccompProfile: { type: 'RuntimeDefault' }
          },
          containers: [{
            name: 'gateway',
            image: `${input.imageRepository}@${input.imageDigest}`,
            imagePullPolicy: 'IfNotPresent',
            ports: [{ name: 'http1', containerPort: 3000 }],
            command: ['node', '/agent/gateway.js'],
            env: gatewayEnv,
            resources: {
              requests: { cpu: '25m', memory: '64Mi' },
              limits: { cpu: '100m', memory: '128Mi' }
            },
            securityContext: {
              allowPrivilegeEscalation: false,
              capabilities: { drop: ['ALL'] },
              readOnlyRootFilesystem: true,
              runAsNonRoot: true,
              runAsUser: 1000,
              seccompProfile: { type: 'RuntimeDefault' }
            },
            volumeMounts: [{
              name: 'runner-control-credential',
              mountPath: '/var/run/secrets/bumpai',
              readOnly: true
            }],
            readinessProbe: {
              httpGet: { path: '/healthz', port: 3000 },
              initialDelaySeconds: 2,
              periodSeconds: 3,
              timeoutSeconds: 2,
              failureThreshold: 20
            }
          }, {
            name: 'runner',
            image: `${input.imageRepository}@${input.imageDigest}`,
            imagePullPolicy: 'IfNotPresent',
            command: ['/agent/start-vite.sh'],
            env: runnerEnv,
            resources: {
              requests: { cpu: '500m', memory: '1Gi', 'ephemeral-storage': '1Gi' },
              limits: { cpu: '1', memory: '2Gi', 'ephemeral-storage': '4Gi' }
            },
            securityContext: {
              allowPrivilegeEscalation: false,
              capabilities: { drop: ['ALL'] },
              readOnlyRootFilesystem: false,
              runAsNonRoot: true,
              runAsUser: 2000,
              runAsGroup: 2000,
              seccompProfile: { type: 'RuntimeDefault' }
            }
          }],
          volumes: [{
            name: 'runner-control-credential',
            secret: {
              secretName: input.secretName,
              defaultMode: 288,
              items: [{ key: 'agent-secret', path: 'agent-secret', mode: 288 }]
            }
          }]
        }
      }
    }
  };
}

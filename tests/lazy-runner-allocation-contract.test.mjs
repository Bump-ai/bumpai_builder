import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../server/controllers/projectLifecycle.ts', import.meta.url), 'utf8');
const checkpointSource = await readFile(new URL('../server/services/checkpoints/create.ts', import.meta.url), 'utf8');
const requestSource = await readFile(new URL('../server/services/runners/RunnerRequestService.ts', import.meta.url), 'utf8');
const allocatorSource = await readFile(new URL('../server/services/runners/RunnerAllocator.ts', import.meta.url), 'utf8');
const provisionerSource = await readFile(new URL('../server/services/runners/RunnerProvisioner.ts', import.meta.url), 'utf8');
const reconcilerSource = await readFile(new URL('../server/services/runners/RunnerReconciler.ts', import.meta.url), 'utf8');
const repositorySource = await readFile(new URL('../server/services/runners/RunnerRepository.ts', import.meta.url), 'utf8');
const kubernetesClientSource = await readFile(new URL('../server/services/runners/RunnerKubernetesClient.ts', import.meta.url), 'utf8');
const agentSource = await readFile(new URL('../server/agent/vite-agent.js', import.meta.url), 'utf8');
const viteServerManagerSource = await readFile(new URL('../server/services/vite/ViteServerManager.ts', import.meta.url), 'utf8');
const generateSource = await readFile(new URL('../server/websocket/handlers/generate.ts', import.meta.url), 'utf8');
const remoteExecutionSource = await readFile(new URL('../server/services/RemoteExecutionService.ts', import.meta.url), 'utf8');
const planHandlerSource = await readFile(new URL('../server/websocket/handlers/plan.ts', import.meta.url), 'utf8');
const builderClientSource = await readFile(new URL('../src/lib/builder/server-client.ts', import.meta.url), 'utf8');
const builderApiSource = await readFile(new URL('../src/lib/builder/web-app-api.ts', import.meta.url), 'utf8');

test('project creation prepares metadata without allocating Vite or mobile runners', () => {
  const activationBody = source.slice(
    source.indexOf('async function activateProjectInBackground'),
    source.indexOf('export function createProject')
  );
  assert.doesNotMatch(activationBody, /PodPool/);
  assert.doesNotMatch(activationBody, /startServer\(/);
  assert.doesNotMatch(activationBody, /activeMobilePodId/);
  assert.match(activationBody, /createInitialTemplateCheckpoint/);
  assert.match(activationBody, /no runner was allocated/);
  assert.match(
    checkpointSource,
    /templates\/react-vite\/\$\{templateVersion\}\/\$\{digestMatch\[1\]\.toLowerCase\(\)\}\/project\.tar\.gz/,
    'Runner V2 project creation must copy from the immutable pinned template object'
  );
});

test('terminal runner requests can retry safely with current immutable release pins', () => {
  assert.match(requestSource, /state: \{ \$in: \['FAILED', 'CANCELLED'\] \}/);
  assert.match(requestSource, /requestedTemplateDigest,/);
  assert.match(requestSource, /requestedImageDigest,/);
  assert.match(requestSource, /state: 'QUEUED'/);
  assert.match(requestSource, /\$unset: \{[\s\S]*failureCode: 1,[\s\S]*failureMessage: 1/);
  assert.match(requestSource, /\{ idempotencyKey, state: \{ \$in: LIVE_REQUEST_STATES \} \}/);
});

test('first warm claim stays in place while restart recovery retains bounded rotation', () => {
  const initialClaimSource = repositorySource.slice(
    repositorySource.indexOf('export async function claimOldestReadyRunner'),
    repositorySource.indexOf('export async function beginRunnerRecovery')
  );
  assert.match(initialClaimSource, /claimPreparedAt: new Date\(\)/);
  assert.doesNotMatch(initialClaimSource, /\$inc: \{ leaseVersion: 1 \}/);
  assert.doesNotMatch(allocatorSource, /rotateClaimedRunner/);
  assert.doesNotMatch(allocatorSource, /Promise\.all\(\[\s*RunnerInstance\.updateOne/);
  assert.match(agentSource, /let currentProjectId = INITIAL_RUNNER_PROJECT_ID/);
  assert.match(agentSource, /Bound the existing warm pod in place/);
  assert.match(agentSource, /inPlaceWarmClaim: STARTED_AS_WARM_RUNNER/);
  assert.match(provisionerSource, /authenticatedHealth\(runner, runner\.revisionName, true\)/);
  assert.match(reconcilerSource, /health\.projectId !== runner\.projectId\.toString\(\)[\s\S]*runner_project_fence_changed/);
  assert.match(provisionerSource, /replaceSecret[\s\S]*replaceService[\s\S]*claimPreparedAt: new Date\(\)/);
  assert.match(provisionerSource, /runnerServiceReadiness[\s\S]*Runner Knative revision failed before readiness/);
  assert.match(reconcilerSource, /retryCount: \{ \$lt: 8 \}/);
  assert.match(reconcilerSource, /runner\.claimPreparedAt && runner\.leaseVersion > 1[\s\S]*retryUpdate\.\$unset = \{ claimPreparedAt: 1 \}/);
  assert.match(reconcilerSource, /lastErrorCode: 'WARMING_FAILED'/);
  assert.match(reconcilerSource, /RUNNER_READINESS_TIMEOUT_MS/);
  assert.match(reconcilerSource, /runnerReadinessTimedOut\(runner\)/);
  assert.match(reconcilerSource, /readiness exceeded the bounded transition timeout/);
  assert.match(reconcilerSource, /retryShouldBeLogged/);
  assert.match(reconcilerSource, /Bounded runner retry/);
  assert.match(reconcilerSource, /failClaimPreparation/);
  assert.match(reconcilerSource, /\$unset: \{ activeRunnerId: 1, runnerLeaseVersion: 1 \}/);
  assert.match(kubernetesClientSource, /patchNamespacedCustomObject/);
  assert.match(kubernetesClientSource, /path: '\/spec'/);
  assert.doesNotMatch(kubernetesClientSource, /replaceNamespacedCustomObject/);
  assert.match(reconcilerSource, /transitionPollIntervalMs = 1_000/);
  assert.match(reconcilerSource, /runnerStates\.WARMING > 0 \|\| this\.metrics\.runnerStates\.CLAIMING > 0/);
  assert.match(reconcilerSource, /scheduleTransitionWake\(\)/);
  assert.match(reconcilerSource, /advanceWarmingAndClaims\(\)[\s\S]*cleanupSupersededRevisions\(\)[\s\S]*advanceRestores\(\)/);
  assert.match(provisionerSource, /latestCreatedRevisionName[\s\S]*latestReadyRevisionName[\s\S]*deleteRevision/);
  assert.match(kubernetesClientSource, /plural: 'revisions'/);
  assert.match(kubernetesClientSource, /deleteNamespacedCustomObject/);
});

test('failed runner cleanup preserves a request that was atomically recycled to queued', () => {
  assert.match(provisionerSource, /state: 'QUEUED',[\s\S]*assignedRunnerId: \{ \$exists: false \}/);
  assert.match(provisionerSource, /nextState = 'queued'/);
  assert.match(provisionerSource, /runnerStatus: nextState/);
  assert.match(reconcilerSource, /state: completed\.state/);
});

test('production Vite startup uses the fenced Runner V2 identity instead of legacy agent secrets', () => {
  assert.match(viteServerManagerSource, /RUNNER_POOL_V2 === 'true'/);
  assert.match(viteServerManagerSource, /this\.isCloud && \(process\.env\.RUNNER_POOL_V2 === 'true' \|\| this\.knativeService\.getApi\(\)\)/);
  assert.match(viteServerManagerSource, /runnerIdentityService\.getForProject\(projectId\)/);
  assert.match(viteServerManagerSource, /_agent\/health/);
  assert.match(viteServerManagerSource, /health\.runnerId !== identity\.runnerId/);
  assert.match(viteServerManagerSource, /preview_url_update/);
});

test('Runner V2 and local generation verify readiness inline and continue the original request', () => {
  assert.match(generateSource, /if \(isLocalMode\(\) \|\| process\.env\.RUNNER_POOL_V2 === 'true'\) \{[\s\S]*await viteServerManager\.startServer/);
  assert.match(generateSource, /podStatus = viteServerManager\.getPodStatus\(aiProjectIdStr\)/);
  assert.match(generateSource, /podStatus === 'STOPPED' && process\.env\.RUNNER_POOL_V2 !== 'true'/);
});

test('approved plans return to the browser and enter Build through lazy runner allocation', () => {
  const approveHandler = planHandlerSource.slice(planHandlerSource.indexOf('export async function handlePlanApprove'));
  const approveReducer = builderClientSource.slice(
    builderClientSource.indexOf('case "plan_approved"'),
    builderClientSource.indexOf('case "plan_status"')
  );
  assert.match(approveHandler, /type: 'plan_approved'/);
  assert.match(approveHandler, /buildPrompt/);
  assert.doesNotMatch(approveHandler, /handleGenerate/);
  assert.match(approveReducer, /this\.pendingInput = \{ requestId: buildRequestId, input: approvedInput \}/);
  assert.match(approveReducer, /this\.flushPendingGeneration\(\)/);
  assert.match(builderClientSource, /type: "start_dev_server"/);
  assert.match(builderClientSource, /approvedPlanBuild: true/);
  assert.match(builderClientSource, /isInternalApprovedPlanMessage/);
  assert.match(generateSource, /const isApprovedPlanBuild = !replay && \(approvedPlanBuild === true/);
  assert.match(generateSource, /internal model input and must not be duplicated as a giant user bubble/);
});

test('planning conversation and state survive a Builder refresh', () => {
  assert.match(planHandlerSource, /new ChatHistoryManager\(sessionId\)/);
  assert.match(planHandlerSource, /plan-request-\$\{requestId\}/);
  assert.match(planHandlerSource, /planningAcknowledgement\(prompt\)/);
  assert.match(builderApiSource, /planState: normalizeProductionPlanState\(project\)/);
  assert.match(builderClientSource, /restorePlanningConversation\(messages, bootstrap\.planState\)/);
  assert.match(builderClientSource, /this\.restorePlanInput\(bootstrap\.planState\)/);
});

test('Runner V2 and local control requests retry only transient transport and gateway failures', () => {
  assert.match(remoteExecutionSource, /\['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'\]/);
  assert.match(remoteExecutionSource, /\[502, 503, 504\]\.includes/);
  assert.match(remoteExecutionSource, /isNetworkError && \(isLocalMode\(\) \|\| process\.env\.RUNNER_POOL_V2 === 'true'\) && retryCount < 3/);
  assert.match(remoteExecutionSource, /retryCount < 1 && !isLocalMode\(\) && process\.env\.RUNNER_POOL_V2 !== 'true'/);
  assert.match(remoteExecutionSource, /500 \* \(2 \*\* retryCount\)/);
  assert.doesNotMatch(remoteExecutionSource, /\[401, 403, 409/);
});

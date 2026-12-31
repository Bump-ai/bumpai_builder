import { scaled } from "./config.mjs";
import { fileTreePayload, livePreviewUrl, sendToSession } from "./runtime.mjs";
import { mockStore } from "./store.mjs";

const boots = new Map();
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, scaled(milliseconds)));

function bootDuration(projectId) {
  const jitter = [...projectId].reduce((sum, character) => sum + character.charCodeAt(0), 0) % 5001;
  return 10000 + jitter;
}

export function startPod(project) {
  if (project.podStatus === "ready") return Promise.resolve(project);
  if (boots.has(project.projectId)) return boots.get(project.projectId);

  const boot = (async () => {
    project.podStatus = "booting";
    mockStore.update(project);
    sendToSession(project.sessionId, { type: "pod_status", status: "booting" });

    await wait(bootDuration(project.projectId));

    project.podStatus = "ready";
    if (project.projectStatus === "creating") {
      project.projectStatus = "active";
    }
    mockStore.update(project);
    sendToSession(project.sessionId, { type: "pod_status", status: "ready" });
    if (project.projectStatus === "active" && !project.hasSuccessfulBuild) {
      sendToSession(project.sessionId, {
        type: "project_metadata_updated",
        projectId: project.projectId,
      });
    }

    if (project.hasSuccessfulBuild) {
      sendToSession(project.sessionId, {
        type: "preview_url_update",
        url: livePreviewUrl(project),
        isAlreadyRunning: true,
      });
    }

    sendToSession(project.sessionId, { type: "projectfilesupdate", payload: fileTreePayload(project.files) });
    boots.delete(project.projectId);
    return project;
  })().catch((error) => {
    boots.delete(project.projectId);
    project.podStatus = "stopped";
    mockStore.update(project);
    sendToSession(project.sessionId, {
      type: "error",
      code: "POD_START_FAILED",
      error: error instanceof Error ? error.message : "Failed to start development environment.",
    });
    throw error;
  });

  boots.set(project.projectId, boot);
  return boot;
}

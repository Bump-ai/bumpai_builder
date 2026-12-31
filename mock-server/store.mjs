import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.mjs";

const statePath = path.join(config.dataDir, "state.json");

const now = () => new Date().toISOString();
const stableId = (prefix) => `${prefix}-${randomUUID()}`;

function readState() {
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return { projects: {}, sequence: 0, events: [] };
  }
}

export class MockStore {
  constructor() {
    fs.mkdirSync(config.dataDir, { recursive: true });
    this.state = readState();
    this.state.projects ||= {};
    this.state.events ||= [];
    this.state.sequence ||= 0;
    for (const project of Object.values(this.state.projects)) {
      project.projectStatus ||= project.hasSuccessfulBuild ? "active" : "creating";
      project.podStatus = "stopped";
      project.activeRequest = null;
    }
    this.save();
  }

  save() {
    // A rename-over-existing-file can intermittently fail with EPERM on
    // Windows when the file is briefly observed or scanned. This is local
    // mock data, so a direct synchronous write is the reliable option.
    fs.writeFileSync(statePath, JSON.stringify(this.state, null, 2));
  }

  ensureProject(projectId) {
    if (!this.state.projects[projectId]) {
      this.state.projects[projectId] = {
        projectId,
        aiProjectId: stableId("ai"),
        sessionId: stableId("session"),
        projectStatus: "creating",
        podStatus: "stopped",
        hasSuccessfulBuild: false,
        creditsBalance: 10,
        creditsConsumed: 0,
        staticVersion: 0,
        liveVersion: 0,
        staticHtml: "",
        workingHtml: "",
        files: [],
        references: [],
        messages: [],
        tasks: [],
        checkpoints: [],
        activeRequest: null,
        createdAt: now(),
        updatedAt: now(),
      };
      this.save();
    }
    return this.state.projects[projectId];
  }

  projectBySession(sessionId) {
    return Object.values(this.state.projects).find((project) => project.sessionId === sessionId) || null;
  }

  projectByAiId(aiProjectId) {
    return Object.values(this.state.projects).find((project) => project.aiProjectId === aiProjectId) || null;
  }

  update(project) {
    project.updatedAt = now();
    this.state.projects[project.projectId] = project;
    this.save();
    return project;
  }

  nextEvent(sessionId, event) {
    this.state.sequence += 1;
    const envelope = {
      ...event,
      sequence: this.state.sequence,
      timestamp: Date.now(),
      sessionId,
    };
    this.state.events.push(envelope);
    if (this.state.events.length > 1000) this.state.events.splice(0, this.state.events.length - 1000);
    this.save();
    return envelope;
  }

  events(sessionId) {
    return this.state.events.filter((event) => !sessionId || event.sessionId === sessionId);
  }

  clearConversation(project) {
    project.messages = [];
    project.references = [];
    project.tasks = [];
    project.activeRequest = null;
    return this.update(project);
  }
}

export const mockStore = new MockStore();

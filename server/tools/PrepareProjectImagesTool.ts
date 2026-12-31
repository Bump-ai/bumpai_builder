import path from 'node:path';
import { ProjectImageService } from '../services/ProjectImageService.js';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';

export class PrepareProjectImagesTool {
  name = 'prepare_project_images';
  description = 'Inspect static image URLs across app source, styles, HTML and public data. Verify and bundle valid originals locally, and report all broken image references together. build_project also runs this automatically.';
  private readonly projectId: string;
  constructor(workingDir: string) { this.projectId = path.basename(workingDir).replace(/^project-/, ''); }
  toGeminiFunction() { return { name: this.name, description: this.description, parameters: { type: 'object', properties: {} } }; }
  async execute(_params: Record<string, never>, options?: { abortSignal?: AbortSignal }) {
    return new ProjectImageService(RemoteExecutionService).prepare(this.projectId, { signal: options?.abortSignal });
  }
}

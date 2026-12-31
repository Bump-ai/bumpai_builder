// File: server/tools/SetAppNameTool.ts
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import { logToolManager, errorToolManager } from '../utils/FileLogger.js';
import * as path from 'path';
import * as cheerio from 'cheerio';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';

interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export class SetAppNameTool {
  name = 'set_app_name';
  description = `Sets the application name across package.json, index.html, and the database. Updates package.json (name field), index.html (<title>, og:title, twitter:title), and saves only the display name to the project database. Publishing and public subdomain selection remain explicit user actions. Call this BEFORE create_tasks when the user specifies a project/app name. Returns a summary of changes made.`;

  private projectId: string;

  constructor(workingDir: string) {
    const folderName = path.basename(workingDir);
    this.projectId = folderName.replace('project-', '');
  }

  toGeminiFunction() {
    return {
      name: this.name,
      description: this.description,
      parameters: {
        type: 'object',
        properties: {
          appName: {
            type: 'string',
            description: 'The new application name to set across all project files.'
          }
        },
        required: ['appName']
      }
    };
  }

  async execute(params: { appName: string }, options?: ToolCallOptions): Promise<string> {
    const { appName } = params;

    if (!appName || appName.trim().length === 0) {
      throw new Error('appName must be a non-empty string.');
    }

    const sanitizedAppName = appName.trim();
    const slugifiedName = this.slugify(sanitizedAppName);
    const changes: string[] = [];

    try {
      logToolManager(`[SetAppNameTool] Setting app name to "${sanitizedAppName}" for project ${this.projectId}`);

      await this.updatePackageJson(slugifiedName, changes);
      await this.updateIndexHtml(sanitizedAppName, changes);
      await this.saveToDatabase(sanitizedAppName, changes);

      if (changes.length === 0) {
        return `App name is already set to "${sanitizedAppName}". No changes needed.`;
      }

      const summary = changes.join('\n');
      logToolManager(`[SetAppNameTool] App name set successfully. Changes:\n${summary}`);
      return `App name set to "${sanitizedAppName}" successfully.\n\nChanges made:\n${summary}`;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      errorToolManager(`[SetAppNameTool] ERROR: ${msg}`);
      throw error;
    }
  }

  private async updatePackageJson(slugName: string, changes: string[]): Promise<void> {
    try {
      const content = await RemoteExecutionService.readFile(this.projectId, 'package.json');
      const pkg = JSON.parse(content);

      const oldName = pkg.name || '';
      if (oldName === slugName) {
        return;
      }

      pkg.name = slugName;
      await RemoteExecutionService.writeFile(this.projectId, 'package.json', JSON.stringify(pkg, null, 2));
      changes.push(`package.json: name "${oldName}" -> "${slugName}"`);
    } catch (e: any) {
      if (e.code === 'ENOENT' || e.message.includes('not found')) return;
      throw new Error(`Failed to update package.json: ${e.message}`);
    }
  }

  private async updateIndexHtml(appName: string, changes: string[]): Promise<void> {
    try {
      const content = await RemoteExecutionService.readFile(this.projectId, 'index.html');
      const $ = cheerio.load(content);
      let modified = false;

      const titleEl = $('title');
      if (titleEl.length > 0) {
        titleEl.text(appName);
        modified = true;
      }

      const ogTitle = $('meta[property="og:title"]');
      if (ogTitle.length > 0) {
        ogTitle.attr('content', appName);
        modified = true;
      }

      const twitterTitle = $('meta[name="twitter:title"]');
      if (twitterTitle.length > 0) {
        twitterTitle.attr('content', appName);
        modified = true;
      }

      if (modified) {
        await RemoteExecutionService.writeFile(this.projectId, 'index.html', $.html());
        changes.push('index.html: updated <title>, og:title, twitter:title');
      }
    } catch (e: any) {
      if (e.code === 'ENOENT' || e.message.includes('not found')) return;
      throw new Error(`Failed to update index.html: ${e.message}`);
    }
  }

  private async saveToDatabase(displayName: string, changes: string[]): Promise<void> {
    try {
      const project = await ProjectMetadata.findOne({ aiProjectId: this.projectId });
      if (!project) {
        changes.push(`database: project not found (skipped)`);
        return;
      }

      const oldName = project.name || '';
      if (oldName === displayName) return;

      project.name = displayName;
      await project.save();
      changes.push(`database: display name saved`);
    } catch (e: any) {
      changes.push(`database: failed to save (${e.message})`);
    }
  }

  private slugify(text: string): string {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .substring(0, 50) || 'my-app';
  }
}

// File: server/tools/GetContextTool.ts
import * as path from 'path';
import * as fs from 'fs/promises';
import ProjectMetadata from '../models/ProjectMetadata.mongoose.js';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import type { GenerationDatabaseMode } from '../services/supabase/generation-policy.js';
import type { UsableConnector } from './connectorRegistry.js';

import { renderProjectBriefContext } from './projectBriefContext.js';


interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

const bumpBackendGuidance = [
  'Use setup_app_database for requested durable data. For an enable-only request, call it with provisionOnly: true.',
  'Inspect the actual schema with get_app_database_schema. Use plan_app_database_access to infer the intended audience before changes, then apply the exact plan with apply_app_database_migration. Test both intended collaboration and private-record denial.',
  'Use setup_app_auth for visitor sign-in and Google/Bump AI linking from signed-in Account settings (restoreMaintainedClient: true for upgrades). Use manage_app_users or configure_app_auth for registered accounts and sign-in settings.',
  'Use the available function and job tools for server actions and durable schedules. Follow their runtime and permission instructions.',
  'Use verify_app_backend for backend requirements and policies. Exhaustive permission fixtures and browser journeys belong to an explicitly requested Deep Security Scan.',
].join(' ');

export class GetContextTool {
  name = 'get_context';
  description = 'Gathers project context, including connector tool guidance, file structure, config files, and design standards.';

  private workingDir: string;
  private projectId: string;

  constructor(
    workingDir: string,
    private readonly requestingUserId?: string,
    private readonly databaseMode: GenerationDatabaseMode = 'bump',
    private readonly connectors: readonly UsableConnector[] = [],
  ) {
    this.workingDir = workingDir;
    const projectFolderName = path.basename(workingDir);
    this.projectId = projectFolderName.replace('project-', '');
  }

  toGeminiFunction() {
    return {
      name: this.name,
      description: this.description,
      parameters: { type: 'object', properties: {} },
    };
  }

  async execute(params: {}, options?: ToolCallOptions): Promise<string> {
    try {
      console.log(`[GetContextTool] Gathering context for project: ${this.projectId}`);

      // 1. Check if context was already supplied (edit vs new project)
      // ToolManager is keyed by AIProject._id (the Vite pod/project ID), not by
      // ProjectMetadata._id. Querying by document ID makes every request look
      // like a first build and repeatedly appends the first-build design rubric.
      const project = await ProjectMetadata.findOne({ aiProjectId: this.projectId }).select('contextSupplied description planningPrompt hasSuccessfulBuild lastCheckpointId').lean();
      const contextAlreadySupplied = project?.contextSupplied || false;

      // 2. Batch-read config files and CSS from vite pod in parallel
      const cssFiles = [
        'src/index.css',
        'src/styles/variables.css',
        'src/styles/base.css',
        'src/styles/utilities.css',
        'src/styles/fonts.css',
      ];
      const guidanceFiles = ['AGENTS.md', 'roadmap.md', 'bunfig.toml'];

      const readPromises = [
        RemoteExecutionService.readFile(this.projectId, 'package.json'),
        RemoteExecutionService.readFile(this.projectId, 'vite.config.ts'),
        RemoteExecutionService.readFile(this.projectId, 'src/App.tsx'),
        RemoteExecutionService.getFileTree(this.projectId, '.'),
        ...cssFiles.map((f) => RemoteExecutionService.readFile(this.projectId, f)),
        ...guidanceFiles.map((f) => RemoteExecutionService.readFile(this.projectId, f)),
      ];

      const results = await Promise.allSettled(readPromises);

      const packageJson = results[0].status === 'fulfilled' ? results[0].value : '';
      const viteConfig = results[1].status === 'fulfilled' ? results[1].value : '';
      const appTsx = results[2].status === 'fulfilled' ? results[2].value : '';
      const fileTree = results[3].status === 'fulfilled' ? this.formatFileTree(results[3].value as any[]) : '';
      const cssContents = cssFiles.map((f, i) => {
        const result = results[4 + i];
        return {
          path: f,
          content: result.status === 'fulfilled' ? (result as PromiseFulfilledResult<string>).value : '',
        };
      });

      if (results[0].status === 'rejected') console.warn('[GetContextTool] Could not read package.json:', results[0].reason);
      if (results[1].status === 'rejected') console.warn('[GetContextTool] Could not read vite.config.ts:', results[1].reason);
      if (results[2].status === 'rejected') console.warn('[GetContextTool] src/App.tsx not found:', results[2].reason);
      if (results[3].status === 'rejected') console.warn('[GetContextTool] Could not get file tree:', results[3].reason);

      // 3. Build context response
      let context = '=== PROJECT CONTEXT ===\n\n';
      context += renderProjectBriefContext(project);
      context += '--- Current build state ---\n';
      context += `Previously completed a durable build: ${project?.hasSuccessfulBuild === true ? 'yes' : 'no'}\n`;
      context += `Current checkpoint: ${project?.lastCheckpointId || 'none'}\n`;
      context += 'A restored checkpoint changes current source files but does not erase build history. Inspect the current file tree and references before reusing an image URL.\n\n';

      context += '--- Connector tools for this run ---\n';
      context += this.connectors.length
        ? this.connectors.map(connector => `- ${connector.name} (${connector.capabilities}). ${connector.guidance}`).join('\n')
        : 'No external connector tools are registered for this run.';
      context += '\n\n';
      if (this.databaseMode === 'bump') {
        context += `--- App backend ---\n${bumpBackendGuidance}\n\n`;
      } else if (this.databaseMode === 'supabase-paused') {
        context += '--- App backend ---\nPreserve the existing app backend. Setup is currently unavailable. Continue only changes independent of the backend.\n\n';
      }

      context += '--- File Structure ---\n';
      context += fileTree || '(unable to retrieve)\n\n';

      context += '--- package.json ---\n';
      context += packageJson || '(unable to retrieve)\n\n';

      context += '--- vite.config.ts ---\n';
      context += viteConfig || '(unable to retrieve)\n\n';

      for (const [index, file] of guidanceFiles.entries()) {
        const result = results[4 + cssFiles.length + index];
        if (result.status === 'fulfilled' && result.value) {
          context += `--- ${file} ---\n${String(result.value).slice(0, 12000)}\n\n`;
        }
      }

      if (appTsx) {
        context += '--- src/App.tsx ---\n';
        context += appTsx + '\n\n';
      }

      // CSS / Design system files
      for (const css of cssContents) {
        if (css.content) {
          context += `--- ${css.path} ---\n`;
          context += css.content + '\n\n';
        }
      }

      // 4. Append the design decision rubric ONLY if this is the first time (new project)
      if (!contextAlreadySupplied) {
        console.log('[GetContextTool] First-time context supply — appending design decision rubric');
        const templatePath = path.join(process.cwd(), 'server', 'prompts', 'react_vite_template.md');
        try {
          const templateContent = await fs.readFile(templatePath, 'utf-8');
          context += '=== DESIGN DECISION RUBRIC ===\n';
          context += 'Use this rubric to make project-specific decisions. It is not a layout template and must not be copied verbatim.\n\n';
          context += templateContent + '\n\n';
        } catch (e) {
          console.error('[GetContextTool] Could not read design decision rubric:', e);
        }

        // Mark context as supplied for future calls
        await ProjectMetadata.updateOne({ aiProjectId: this.projectId }, { $set: { contextSupplied: true } });
      }

      // 5. Final instruction
      context += '=== INSTRUCTION ===\n';
      context += 'If the user has specified an app/project name and you have NOT already called `set_app_name`, call it NOW with the app name before proceeding.\n';
      context += 'Based on all the context above and the user request, call `create_tasks` to generate the granular list of file creations or modifications needed.\n';
      context += 'Each task should be a specific, actionable step (e.g., "Create src/components/Header.tsx with navigation UI", "Update src/App.tsx to add routing", etc.).\n';
      context += 'Keep roadmap.md aligned with agreed product milestones when scope or completion changes. It is a concise summary, not a duplicate tool log; never claim unverified work is complete.\n';
      context += 'If this is a new project, use the Design Decision Rubric to choose a composition archetype around the primary action, a restrained surface strategy, and avoided conventions. Default to a minimal interface with only necessary visible regions and progressive disclosure for secondary controls. Preserve the user’s explicit style, reference, requested functionality, and necessary data-rich screens. A signature motif, decorative panel, or landing page is not required.\n';
      context += 'If this is an edit to an existing project, focus only on the specific changes requested — do NOT rebuild the entire app.';

      return context;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`[GetContextTool] Failed: ${msg}`);
      throw error;
    }
  }

  private formatFileTree(tree: any[], indent = 0): string {
    if (!tree || tree.length === 0) return '(empty)';
    
    const prefix = '  '.repeat(indent);
    return tree
      .filter((item: any) => item !== null)
      .map((item: any) => {
        if (item.type === 'directory') {
          return `${prefix}${item.name}/\n${this.formatFileTree(item.children || [], indent + 1)}`;
        }
        return `${prefix}${item.name}`;
      })
      .join('\n');
  }
}

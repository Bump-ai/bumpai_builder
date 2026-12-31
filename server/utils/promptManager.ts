// File: server/utils/promptManager.ts
import * as fs from 'fs/promises';
import * as path from 'path';

/**
 * Loads and combines system prompts, injecting dynamic context based on the SPECIFIC project path.
 * @param projectPath - The absolute path to the user's specific project folder.
 * @returns A promise that resolves to the full, processed system instruction string.
 */ 
export async function loadAndProcessSystemPrompt(projectPath: string): Promise<string> {
  try {
    // The templates live in the SERVER's directory, not the user's project directory
    const serverRoot = process.cwd(); 
    const promptsDir = path.join(serverRoot, 'server', 'prompts');
    
    const systemPath = path.join(promptsDir, 'expo_system.md');
    const contextPath = path.join(promptsDir, 'expo_context.md');

    const systemPrompt = await fs.readFile(systemPath, 'utf-8');
    let contextPrompt = await fs.readFile(contextPath, 'utf-8');

    // Define absolute paths for injection based on the USER'S project
    const absoluteAppPath = path.resolve(projectPath);
    const absolutePackageJsonPath = path.join(absoluteAppPath, 'package.json');

    // Replace placeholders with dynamic, absolute paths for the specific agent
    contextPrompt = contextPrompt
      .replace(/{ABSOLUTE_APP_PATH}/g, absoluteAppPath)
      // Support both placeholder naming conventions just in case
      .replace(/{PROJECT_DIRECTORY}/g, absoluteAppPath)
      .replace(/{ABSOLUTE_PACKAGE_JSON_PATH}/g, absolutePackageJsonPath);

    // ✅ COMBINE: Both prompts are concatenated into a single string.
    const fullPrompt = `${systemPrompt}\n\n${contextPrompt}`;
    
    console.log(`[PromptManager] ✅ System prompt processed for project: ${path.basename(projectPath)}`);
    return fullPrompt;

  } catch (error) {
    console.error(`[PromptManager] ❌ Failed to load system prompts:`, error);
    // Provide a basic fallback prompt if file loading fails
    return 'You are a helpful Expo and React Native development assistant.';
  }
}
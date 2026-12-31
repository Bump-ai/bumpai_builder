// File: server/tools/ReplaceInFileTool.ts
import * as path from 'path';
import { RemoteExecutionService } from '../services/RemoteExecutionService.js';
import { logReplaceInFileTool, errorReplaceInFileTool } from '../utils/FileLogger.js';
import { parseSearchReplaceDiff } from '../validation/searchReplaceDiff.js';

// Interface for the `options` object that can be passed during execution.
interface ToolCallOptions {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

export class ReplaceInFileTool {
    name = 'replace_in_file';
    description = `Replace content in a file using a strict SEARCH/REPLACE block format.`;
    private projectId: string;

    constructor(workingDir: string) {
        const folderName = path.basename(workingDir);
        this.projectId = folderName.replace('project-', '');
    }

    // This helper function is preserved in its entirety.
    private lineTrimmedFallbackMatch(originalContent: string, searchContent: string, startIndex: number): [number, number] | false {
        const originalLines = originalContent.split('\n');
        const searchLines = searchContent.split('\n');

        let startLineNum = 0;
        let currentIndex = 0;
        while (currentIndex < startIndex && startLineNum < originalLines.length) {
            currentIndex += originalLines[startLineNum].length + 1; // +1 for \n
            startLineNum++;
        }

        for (let i = startLineNum; i <= originalLines.length - searchLines.length; i++) {
            let matches = true;
            for (let j = 0; j < searchLines.length; j++) {
                if (originalLines[i + j].trim() !== searchLines[j].trim()) {
                    matches = false;
                    break;
                }
            }

            if (matches) {
                let matchStartIndex = 0;
                for (let k = 0; k < i; k++) {
                    matchStartIndex += originalLines[k].length + 1;
                }

                let matchEndIndex = matchStartIndex;
                for (let k = 0; k < searchLines.length; k++) {
                    matchEndIndex += originalLines[i + k].length + 1;
                }
                
                return [matchStartIndex, matchEndIndex - 1];
            }
        }
        return false;
    }

    // This helper function is preserved in its entirety.
    private blockAnchorFallbackMatch(originalContent: string, searchContent: string, startIndex: number): [number, number] | false {
        const originalLines = originalContent.split('\n');
        const searchLines = searchContent.split('\n');

        if (searchLines.length < 3) return false;

        const firstLineSearch = searchLines[0].trim();
        const lastLineSearch = searchLines[searchLines.length - 1].trim();
        const searchBlockSize = searchLines.length;

        let startLineNum = 0;
        let currentIndex = 0;
        while (currentIndex < startIndex && startLineNum < originalLines.length) {
            currentIndex += originalLines[startLineNum].length + 1;
            startLineNum++;
        }

        for (let i = startLineNum; i <= originalLines.length - searchBlockSize; i++) {
            if (originalLines[i].trim() !== firstLineSearch) continue;
            if (originalLines[i + searchBlockSize - 1].trim() !== lastLineSearch) continue;

            let matchStartIndex = 0;
            for (let k = 0; k < i; k++) {
                matchStartIndex += originalLines[k].length + 1;
            }

            let matchEndIndex = matchStartIndex;
            for (let k = 0; k < searchBlockSize; k++) {
                matchEndIndex += originalLines[i + k].length + 1;
            }

            return [matchStartIndex, matchEndIndex - 1];
        }
        return false;
    }

    toGeminiFunction() {
        return {
            name: this.name,
            description: this.description,
            parameters: {
                type: 'object',
                properties: {
                    path: {
                        type: 'string',
                        description: 'The path to the file to modify.'
                    },
                    diff: {
                        type: 'string',
                        description: `A block of text containing the exact content to find and replace, using this precise multi-line format:
------- SEARCH
[The exact, multi-line content you want to find]
=======
[The new, multi-line content you want to replace it with]
+++++++ REPLACE`
                    }
                },
                required: ['path', 'diff']
            }
        };
    }

    async execute(params: { path: string; diff: string }, options?: ToolCallOptions): Promise<string> {
        const { path: filePath, diff } = params;
        logReplaceInFileTool(`[ReplaceInFileTool] EXECUTE START - File: ${filePath}, Project: ${this.projectId}`);

        try {
            if (options?.abortSignal?.aborted) throw new Error('Operation aborted');

            // Reject an unusable model patch before contacting the runner. No
            // project source can have changed when this validation fails.
            const diffBlocks = parseSearchReplaceDiff(diff);

            // 1. ✅ REMOTE READ
            // We fetch content from the pod instead of local NFS
            const originalContent = await RemoteExecutionService.readFile(this.projectId, filePath);
            
            // 2. LOGIC (Local Processing)
            // We still process the string manipulation on the main server to save pod CPU
            const replacements: Array<{ start: number; end: number; content: string }> = [];
            let lastProcessedIndex = 0;

            for (const block of diffBlocks) {
                const searchContent = block.search;
                const replaceContent = block.replacement;

                let match: [number, number] | false = false;
                const exactIndex = originalContent.indexOf(searchContent, lastProcessedIndex);
                
                if (exactIndex !== -1) {
                    match = [exactIndex, exactIndex + searchContent.length];
                } else if ((match = this.lineTrimmedFallbackMatch(originalContent, searchContent, lastProcessedIndex))) {
                    // Fallback 1
                } else if ((match = this.blockAnchorFallbackMatch(originalContent, searchContent, lastProcessedIndex))) {
                    // Fallback 2
                }

                if (match) {
                    const [start, end] = match;
                    replacements.push({ start, end, content: replaceContent });
                    lastProcessedIndex = end;
                } else {
                    throw new Error(`SEARCH block not found in ${filePath}.`);
                }
            }

            replacements.sort((a, b) => a.start - b.start);
            let newContent = "";
            let currentPos = 0;
            for (const rep of replacements) {
                newContent += originalContent.slice(currentPos, rep.start);
                newContent += rep.content;
                currentPos = rep.end;
            }
            newContent += originalContent.slice(currentPos);

            // 3. ✅ REMOTE WRITE
            // Send the modified content back to the pod
            await RemoteExecutionService.writeFile(this.projectId, filePath, newContent);

            return `Successfully replaced ${replacements.length} block(s) in ${filePath}.`;
            
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            errorReplaceInFileTool(`[ReplaceInFileTool] ERROR: ${msg}`);
            throw error;
        }
    }
}

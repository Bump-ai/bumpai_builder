// File: server/utils/pathUtils.ts
import * as path from 'path';
import { promises as fs, existsSync, mkdirSync, realpathSync } from 'fs';
import { PROJECTS_ROOT, TEMPLATES_ROOT as IMPORTED_TEMPLATES_ROOT, UPLOADS_ROOT as IMPORTED_UPLOADS_ROOT } from '../config/paths.js';

export const GENERATED_PROJECTS_ROOT = PROJECTS_ROOT;
export const TEMPLATES_ROOT = IMPORTED_TEMPLATES_ROOT;
export const UPLOADS_ROOT = IMPORTED_UPLOADS_ROOT;

// Ensure directories exist
[GENERATED_PROJECTS_ROOT, UPLOADS_ROOT].forEach(dir => {
    if (!existsSync(dir)) {
        try { mkdirSync(dir, { recursive: true }); } 
        catch (error) { console.error(`[PathUtils] Failed to create ${dir}: ${error}`); }
    }
});

/**
 * Checks if 'target' is inside 'base'.
 * Robust against Windows case insensitivity (C:\ vs c:\) and relative paths.
 */
function isPathInside(base: string, target: string): boolean {
  const relative = path.relative(base, target);
  // If relative path starts with '..' or is absolute (different drive on Windows), it's outside.
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Resolves a relative path and ensures it stays within the intended base directory.
 * PROTECTS AGAINST: Path Traversal (../../) and Symlink Attacks.
 * WORKS ON: Linux, macOS, and Windows.
 */
export async function resolveAndValidatePath(
  requestedPath: string, 
  basePath: string, 
  mustExist = false
): Promise<{ resolvedPath: string; valid: boolean; exists: boolean; error?: string }> {
  try {
    // 1. Resolve absolute path (handles ../..)
    const absoluteBase = path.resolve(basePath);
    const absoluteTarget = path.resolve(absoluteBase, requestedPath);
    const physicalExists = existsSync(absoluteTarget);

    // 2. Check strict containment (Logical check)
    if (!isPathInside(absoluteBase, absoluteTarget)) {
      return { 
        resolvedPath: absoluteTarget, 
        valid: false, 
        exists: physicalExists,
        error: 'Access Denied: Path traversal detected.' 
      };
    }

    // 3. Symlink Protection (The "Real Path" Check)
    try {
      // If file exists, resolve its real physical path on disk
      if (physicalExists) {
        const realPath = realpathSync(absoluteTarget);
        if (!isPathInside(absoluteBase, realPath)) {
          return { 
            resolvedPath: absoluteTarget, 
            valid: false, 
            exists: physicalExists,
            error: 'Access Denied: Symlink points outside project boundary.' 
          };
        }
      } else {
        // If file doesn't exist (e.g. writing new file), check parent dir
        const parentDir = path.dirname(absoluteTarget);
        if (existsSync(parentDir)) {
          const realParent = realpathSync(parentDir);
          if (!isPathInside(absoluteBase, realParent)) {
            return { 
              resolvedPath: absoluteTarget, 
              valid: false, 
              exists: physicalExists,
              error: 'Access Denied: Parent directory symlinked outside project.' 
            };
          }
        }
      }
    } catch (e) {
      // If realpath fails (system error), deny access to be safe
      return { 
        resolvedPath: absoluteTarget, 
        valid: false, 
        exists: physicalExists,
        error: 'Path resolution error.' 
      };
    }

    // 4. Existence check if required
    if (mustExist && !physicalExists) {
        return { 
          resolvedPath: absoluteTarget, 
          valid: false, 
          exists: false, 
          error: 'File not found' 
        };
    }

    return { 
      resolvedPath: absoluteTarget, 
      valid: true, 
      exists: physicalExists 
    };

  } catch (error) {
    return { 
        resolvedPath: '', 
        valid: false, 
        exists: false,
        error: `Validation Error: ${error instanceof Error ? error.message : String(error)}` 
    };
  }
}

// Helper Wrappers
export function createPathResolver(baseDirectory: string) {
  const absoluteBase = path.resolve(baseDirectory);
  return {
    resolve: (p: string) => path.resolve(absoluteBase, p),
    validate: (p: string) => resolveAndValidatePath(p, absoluteBase),
    baseDir: absoluteBase
  };
}

export function toForwardSlashes(filePath: string): string { return filePath.replace(/\\/g, '/'); }
export function getProjectRoot(startPath?: string): string {
  let current = startPath || process.cwd();
  while (current !== path.dirname(current)) {
    if (existsSync(path.join(current, 'package.json'))) return current;
    current = path.dirname(current);
  }
  return process.cwd();
}
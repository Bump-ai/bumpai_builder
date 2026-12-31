// File: server/utils/PackageManagerDetector.ts
// Utility for detecting package management commands and extracting metadata

export interface PackageCommand {
  manager: 'npm' | 'yarn' | 'pnpm' | 'bun';
  action: 'install' | 'add' | 'remove' | 'update' | 'upgrade' | 'ci' | 'script' | 'other';
  packages?: string[];
  flags?: string[];
  isGlobal?: boolean;
  isDev?: boolean;
  requiresServerRestart?: boolean;
}

export interface DetectionResult {
  isPackageCommand: boolean;
  command?: PackageCommand;
  originalCommand: string;
}

/**
 * PackageManagerDetector - Detects and parses package management commands
 * 
 * Supports:
 * - npm (install, add, remove, update, ci, etc.)
 * - yarn (install, add, remove, upgrade, etc.)
 * - pnpm (install, add, remove, update, etc.)
 * - bun (install, add, remove, etc.)
 * 
 * Features:
 * - Pattern matching for various command formats
 * - Package name and flag extraction
 * - Server restart requirement detection
 * - Extensible design for new package managers
 */
export class PackageManagerDetector {
  // Regex patterns for different package managers
  private static readonly PATTERNS = {
    npm: {
      // Script commands (most specific first)
      script: /^npm\s+(run|start|test|build)\s*(.*)$/i,
      // Remove packages
      remove: /^npm\s+(uninstall|remove|rm|un)\s+(.+)$/i,
      // Update packages
      update: /^npm\s+(update|upgrade)(?:\s+(.+))?$/i,
      // Clean install
      ci: /^npm\s+ci$/i,
      // Basic install command (case-sensitive for action keywords)
      install: /^npm\s+(install|i)(?:\s+(.+))?$/
    },
    yarn: {
      // Script commands (most specific first)
      script: /^yarn\s+(run|start|test|build)\s*(.*)$/i,
      // Add packages
      add: /^yarn\s+add\s+(.+)$/,
      // Remove packages
      remove: /^yarn\s+remove\s+(.+)$/,
      // Upgrade packages
      upgrade: /^yarn\s+upgrade(?:\s+(.+))?$/,
      // Basic install command (only matches "yarn" or "yarn install")
      install: /^yarn\s+install(?:\s+(.+))?$|^yarn$/
    },
    pnpm: {
      // Script commands (most specific first)
      script: /^pnpm\s+(run|start|test|build)\s*(.*)$/i,
      // Add packages
      add: /^pnpm\s+add\s+(.+)$/,
      // Remove packages
      remove: /^pnpm\s+remove\s+(.+)$/,
      // Update packages
      update: /^pnpm\s+update(?:\s+(.+))?$/,
      // Basic install command (case-sensitive for action keywords)
      install: /^pnpm\s+(install|i)(?:\s+(.+))?$/
    },
    bun: {
      // Script commands (most specific first)
      script: /^bun\s+(run|start|test|build)\s*(.*)$/i,
      // Add packages
      add: /^bun\s+add\s+(.+)$/,
      // Remove packages
      remove: /^bun\s+remove\s+(.+)$/,
      // Update packages
      update: /^bun\s+update(?:\s+(.+))?$/,
      // Basic install command (case-sensitive for action keywords)
      install: /^bun\s+install(?:\s+(.+))?$/
    }
  };

  // Commands that typically don't require server restart
  private static readonly SAFE_ACTIONS = new Set(['script', 'run', 'start', 'test', 'build']);

  // Flags that indicate global installation (usually safe)
  private static readonly GLOBAL_FLAGS = new Set(['-g', '--global']);

  // Flags that indicate development dependencies
  private static readonly DEV_FLAGS = new Set(['-D', '--save-dev', '--dev']);

  /**
   * Detect if a command is a package management command and extract metadata
   */
  public static detect(command: string): DetectionResult {
    const trimmedCommand = command.trim();
    
    console.log(`[PackageManagerDetector] Analyzing command: "${trimmedCommand}"`);

    // Special case: Handle uppercase manager names like "NPM INSTALL express"
    // These should be treated as "npm install NPM INSTALL express" (where NPM INSTALL are package names)
    const upperCaseManagerMatch = /^(NPM|YARN|PNPM|BUN)\s+(.+)$/.exec(trimmedCommand);
    let commandToProcess = trimmedCommand;
    
    if (upperCaseManagerMatch) {
      const [, managerName, restOfCommand] = upperCaseManagerMatch;
      commandToProcess = `npm install ${restOfCommand}`;
      console.log(`[PackageManagerDetector] Converting uppercase manager command to: "${commandToProcess}"`);
    }

    // Try to detect each package manager
    for (const manager of ['npm', 'yarn', 'pnpm', 'bun'] as const) {
      const result = this.detectManager(commandToProcess, manager);
      if (result.isPackageCommand) {
        console.log(`[PackageManagerDetector] ✅ Detected ${manager} command:`, result.command);
        return result;
      }
    }

    console.log(`[PackageManagerDetector] ❌ Not a package management command`);
    return {
      isPackageCommand: false,
      originalCommand: trimmedCommand
    };
  }

  /**
   * Detect commands for a specific package manager
   */
  private static detectManager(command: string, manager: 'npm' | 'yarn' | 'pnpm' | 'bun'): DetectionResult {
    const patterns = this.PATTERNS[manager];
    
    for (const [action, pattern] of Object.entries(patterns)) {
      const match = command.match(pattern);
      if (match) {
        const packageCommand = this.parseMatch(manager, action, match, command);
        return {
          isPackageCommand: true,
          command: packageCommand,
          originalCommand: command
        };
      }
    }

    return {
      isPackageCommand: false,
      originalCommand: command
    };
  }

  /**
   * Parse regex match into PackageCommand object
   */
  private static parseMatch(
    manager: 'npm' | 'yarn' | 'pnpm' | 'bun',
    action: string,
    match: RegExpMatchArray,
    originalCommand: string
  ): PackageCommand {
    // For most patterns, packages are in the second capture group (match[2])
    // For yarn install pattern, packages are in the first capture group (match[1])
    // For yarn/pnpm/bun add/remove patterns, packages are in the first capture group (match[1])
    let argsString = '';
    if (manager === 'yarn' && action === 'install') {
      argsString = match[1] || '';
    } else if ((manager === 'yarn' || manager === 'pnpm' || manager === 'bun') && (action === 'add' || action === 'remove')) {
      argsString = match[1] || '';
    } else {
      argsString = match[2] || '';
    }
    const packages = this.extractPackages(argsString);
    const flags = this.extractFlags(argsString);
    
    // Determine action type
    let normalizedAction: PackageCommand['action'];
    switch (action) {
      case 'script':
        normalizedAction = 'script';
        break;
      case 'install':
      case 'i':
      case 'add':
        // Special case: yarn without arguments is install
        if (manager === 'yarn' && !argsString.trim()) {
          normalizedAction = 'install';
        } else if (packages.length > 0) {
          normalizedAction = 'add';
        } else {
          normalizedAction = 'install';
        }
        break;
      case 'remove':
      case 'uninstall':
      case 'rm':
      case 'un':
        normalizedAction = 'remove';
        break;
      case 'update':
      case 'upgrade':
        normalizedAction = 'update';
        break;
      case 'ci':
        normalizedAction = 'ci';
        break;
      case 'run':
      case 'start':
      case 'test':
      case 'build':
        normalizedAction = 'script';
        break;
      default:
        normalizedAction = 'other';
    }

    const isGlobal = flags.some(flag => this.GLOBAL_FLAGS.has(flag));
    const isDev = flags.some(flag => this.DEV_FLAGS.has(flag));
    const requiresServerRestart = this.determineRestartRequirement(
      normalizedAction,
      isGlobal,
      flags,
      originalCommand
    );

    return {
      manager,
      action: normalizedAction,
      packages: packages.length > 0 ? packages : undefined,
      flags: flags.length > 0 ? flags : undefined,
      isGlobal,
      isDev,
      requiresServerRestart
    };
  }

  /**
   * Extract package names from arguments string
   */
  private static extractPackages(argsString: string): string[] {
    if (!argsString.trim()) return [];

    const args = argsString.trim().split(/\s+/);
    const packages: string[] = [];

    for (const arg of args) {
      // Skip flags (start with -)
      if (arg.startsWith('-')) continue;
      
      // Skip common non-package arguments
      if (['--save', '--save-dev', '--save-exact', '--save-optional'].includes(arg)) continue;
      
      // Package names can contain @, /, -, _, dots, and alphanumeric characters
      // This includes version specifiers like react@18.0.0, @types/node@^16.0.0
      if (/^[@a-zA-Z0-9/_.-]+$/.test(arg)) {
        packages.push(arg);
      }
    }

    return packages;
  }

  /**
   * Extract flags from arguments string
   */
  private static extractFlags(argsString: string): string[] {
    if (!argsString.trim()) return [];

    const args = argsString.trim().split(/\s+/);
    const flags: string[] = [];

    for (const arg of args) {
      if (arg.startsWith('-')) {
        flags.push(arg);
      }
    }

    return flags;
  }

  /**
   * Determine if the command requires server restart
   */
  private static determineRestartRequirement(
    action: PackageCommand['action'],
    isGlobal: boolean,
    flags: string[],
    originalCommand: string
  ): boolean {
    // Script commands (run, start, test, build) don't require restart
    if (action === 'script' || this.SAFE_ACTIONS.has(action)) {
      return false;
    }

    // Check the original command for script patterns as fallback
    if (originalCommand.match(/\s+(run|start|test|build)\s/i)) {
      return false;
    }

    // Global installations typically don't affect local project
    if (isGlobal) {
      return false;
    }

    // Commands with --no-save flag don't modify package.json
    if (flags.includes('--no-save')) {
      return false;
    }

    // Commands that modify dependencies require restart
    if (['install', 'add', 'remove', 'update', 'ci'].includes(action)) {
      return true;
    }

    // Default to requiring restart for safety
    return true;
  }

  /**
   * Check if a specific command requires server restart
   */
  public static requiresServerRestart(command: string): boolean {
    const result = this.detect(command);
    return result.isPackageCommand && result.command?.requiresServerRestart === true;
  }

  /**
   * Get a human-readable description of the detected command
   */
  public static getCommandDescription(command: PackageCommand): string {
    const { manager, action, packages, isGlobal, isDev } = command;
    
    let description = `${manager} ${action}`;
    
    if (packages && packages.length > 0) {
      description += ` ${packages.join(', ')}`;
    }
    
    const modifiers: string[] = [];
    if (isGlobal) modifiers.push('globally');
    if (isDev) modifiers.push('as dev dependency');
    
    if (modifiers.length > 0) {
      description += ` (${modifiers.join(', ')})`;
    }
    
    return description;
  }

  /**
   * Get all supported package managers
   */
  public static getSupportedManagers(): string[] {
    return ['npm', 'yarn', 'pnpm', 'bun'];
  }

  /**
   * Check if a command uses a supported package manager
   */
  public static isSupportedManager(command: string): boolean {
    const trimmedCommand = command.trim().toLowerCase();
    return this.getSupportedManagers().some(manager => 
      trimmedCommand.startsWith(`${manager} `) || trimmedCommand === manager
    );
  }
}
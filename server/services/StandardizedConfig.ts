/**
 * Standardized Configuration Interface
 * 
 * This file defines a unified configuration interface to ensure consistency
 * across all components in the system (CoreToolScheduler, EnhancedLangGraphService, 
 * EnhancedToolManager, etc.)
 */

// Base configuration interface that all components should extend
export interface BaseSystemConfig {
  // Execution Configuration
  maxConcurrentTools: number;        // Standardized name (was parallelExecutionLimit)
  defaultTimeoutMs: number;          // Standardized name (was defaultTimeout)
  maxRetries: number;                // Standardized name (was maxRetryAttempts, retryAttempts)
  
  // Auto-approval Configuration
  autoApproveTools: boolean;
  
  // Progress and Monitoring
  enableProgressTracking: boolean;
  enableCancellation: boolean;
  
  // Queue Management
  queueProcessingIntervalMs: number;
  cleanupIntervalMs: number;
  maxHistorySize: number;
}

// Enhanced retry configuration (extends base)
export interface EnhancedRetryConfig extends BaseSystemConfig {
  // Retry Strategy
  baseRetryDelayMs: number;
  maxRetryDelayMs: number;
  backoffMultiplier: number;
  enableJitter: boolean;
  enableIntelligentRetry: boolean;
  
  // Rate Limiting
  globalRetryBudgetPerMinute: number;
  
  // Circuit Breaker
  circuitBreakerFailureThreshold: number;
  circuitBreakerResetTimeoutMs: number;
  
  // Tool-specific configurations
  toolRetryConfigs: Map<string, ToolRetryConfig>;
}

// Workflow-specific configuration
export interface WorkflowConfig extends BaseSystemConfig {
  // Checkpointing and Persistence
  enableCheckpointing: boolean;
  checkpointInterval: number;
  persistenceEnabled: boolean;
  
  // Error Recovery
  errorRecoveryEnabled: boolean;
  
  // Model Configuration
  toolTemperature: number;
  conversationalTemperature: number;
  
  // LangGraph Configuration
  recursionLimit: number;
}

// Tool-specific retry configuration
export interface ToolRetryConfig {
  maxRetries?: number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  backoffMultiplier?: number;
  enableJitter?: boolean;
  retryBudgetPerMinute?: number;
}

// Default configuration values
export const DEFAULT_BASE_CONFIG: BaseSystemConfig = {
  maxConcurrentTools: 5,
  defaultTimeoutMs: 30000,
  maxRetries: 3,
  autoApproveTools: false,
  enableProgressTracking: true,
  enableCancellation: true,
  queueProcessingIntervalMs: 100,
  cleanupIntervalMs: 60000,
  maxHistorySize: 1000
};

export const DEFAULT_ENHANCED_RETRY_CONFIG: Omit<EnhancedRetryConfig, keyof BaseSystemConfig> = {
  baseRetryDelayMs: 1000,
  maxRetryDelayMs: 30000,
  backoffMultiplier: 2,
  enableJitter: true,
  enableIntelligentRetry: true,
  globalRetryBudgetPerMinute: 100,
  circuitBreakerFailureThreshold: 5,
  circuitBreakerResetTimeoutMs: 60000,
  toolRetryConfigs: new Map()
};

export const DEFAULT_WORKFLOW_CONFIG: Omit<WorkflowConfig, keyof BaseSystemConfig> = {
  enableCheckpointing: true,
  checkpointInterval: 30,
  persistenceEnabled: true,
  errorRecoveryEnabled: true,
  toolTemperature: 0.0,
  conversationalTemperature: 0.3,
  recursionLimit: 100
};

// Configuration validation utilities
export class ConfigValidator {
  static validateBaseConfig(config: Partial<BaseSystemConfig>): string[] {
    const errors: string[] = [];
    
    if (config.maxConcurrentTools !== undefined && config.maxConcurrentTools <= 0) {
      errors.push('maxConcurrentTools must be greater than 0');
    }
    
    if (config.defaultTimeoutMs !== undefined && config.defaultTimeoutMs <= 0) {
      errors.push('defaultTimeoutMs must be greater than 0');
    }
    
    if (config.maxRetries !== undefined && config.maxRetries < 0) {
      errors.push('maxRetries must be non-negative');
    }
    
    return errors;
  }
  
  static validateEnhancedRetryConfig(config: Partial<EnhancedRetryConfig>): string[] {
    const errors = this.validateBaseConfig(config);
    
    if (config.baseRetryDelayMs !== undefined && config.baseRetryDelayMs <= 0) {
      errors.push('baseRetryDelayMs must be greater than 0');
    }
    
    if (config.maxRetryDelayMs !== undefined && config.maxRetryDelayMs <= 0) {
      errors.push('maxRetryDelayMs must be greater than 0');
    }
    
    if (config.baseRetryDelayMs !== undefined && config.maxRetryDelayMs !== undefined && 
        config.baseRetryDelayMs > config.maxRetryDelayMs) {
      errors.push('baseRetryDelayMs must not exceed maxRetryDelayMs');
    }
    
    if (config.backoffMultiplier !== undefined && config.backoffMultiplier <= 1) {
      errors.push('backoffMultiplier must be greater than 1');
    }
    
    return errors;
  }
}

// Configuration merger utility
export class ConfigMerger {
  static mergeBaseConfig(base: BaseSystemConfig, override: Partial<BaseSystemConfig>): BaseSystemConfig {
    return { ...base, ...override };
  }
  
  static mergeEnhancedRetryConfig(
    base: EnhancedRetryConfig, 
    override: Partial<EnhancedRetryConfig>
  ): EnhancedRetryConfig {
    const merged = { ...base, ...override };
    
    // Merge tool retry configs if both exist
    if (base.toolRetryConfigs && override.toolRetryConfigs) {
      merged.toolRetryConfigs = new Map([...base.toolRetryConfigs, ...override.toolRetryConfigs]);
    }
    
    return merged;
  }
  
  static mergeWorkflowConfig(
    base: WorkflowConfig, 
    override: Partial<WorkflowConfig>
  ): WorkflowConfig {
    return { ...base, ...override };
  }
}
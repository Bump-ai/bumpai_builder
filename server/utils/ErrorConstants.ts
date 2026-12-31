/**  
 * Centralized Error Constants and Patterns  
 *   
 * This file contains all error messages, patterns, and classifications  
 * used across the error recovery system to avoid repetition and ensure consistency.  
 */  
  
// SDK Error Patterns  
export const SDK_ERROR_PATTERNS = {  
  GOOGLE_AI_STREAM_PARSE: 'Failed to parse stream',  
  GOOGLE_AI_ERROR_PREFIX: 'GoogleGenerativeAI Error',  
  GOOGLE_AI_NETWORK: 'fetch failed',  
  GOOGLE_AI_RATE_LIMIT: 'rate limit',  
  GOOGLE_AI_QUOTA: 'quota exceeded'  
} as const;  
  
// Network Error Patterns  
export const NETWORK_ERROR_PATTERNS = {  
  CONNECTION_RESET: 'ECONNRESET',  
  TIMEOUT: 'ETIMEDOUT',  
  NOT_FOUND: 'ENOTFOUND',  
  RATE_LIMIT: 'Rate limit',  
  SERVICE_UNAVAILABLE: 'Service temporarily unavailable'  
} as const;  
  
// File System Error Patterns  
export const FILE_ERROR_PATTERNS = {  
  PERMISSION_DENIED: 'EACCES',  
  PERMISSION_ERROR: 'EPERM',  
  NO_SPACE: 'ENOSPC',  
  NO_MEMORY: 'ENOMEM',  
  FILE_NOT_FOUND: 'ENOENT'  
} as const;  
  
// Error Classification Helpers  
export class ErrorPatternMatcher {  
  static isSDKCleanupError(error: Error): boolean {  
    const message = error.message.toLowerCase();  
    return message.includes(SDK_ERROR_PATTERNS.GOOGLE_AI_STREAM_PARSE.toLowerCase()) ||  
           message.includes(SDK_ERROR_PATTERNS.GOOGLE_AI_ERROR_PREFIX.toLowerCase());  
  }  
  
  static isNetworkError(error: Error): boolean {  
    const message = error.message.toLowerCase();  
    return Object.values(NETWORK_ERROR_PATTERNS).some(pattern =>   
      message.includes(pattern.toLowerCase())  
    );  
  }  
  
  static isFileSystemError(error: Error): boolean {  
    const message = error.message.toLowerCase();  
    return Object.values(FILE_ERROR_PATTERNS).some(pattern =>   
      message.includes(pattern.toLowerCase())  
    );  
  }  
  
  static shouldIgnoreError(error: Error): boolean {  
    return this.isSDKCleanupError(error);  
  }  
}  
  
// Recovery Strategy Constants  
export const RECOVERY_MESSAGES = {  
  SDK_CLEANUP_IGNORED: 'Stream completed successfully despite SDK cleanup error',  
  NETWORK_RETRY: 'Network error detected, retrying with backoff',  
  PARAMETER_CORRECTED: 'Parameters corrected and retrying',  
  LLM_CORRECTION_APPLIED: 'LLM correction applied, retrying execution'  
} as const;
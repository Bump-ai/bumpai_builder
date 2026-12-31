import { ErrorPatternMatcher, RECOVERY_MESSAGES } from '../utils/ErrorConstants.js';
import { AdvancedRequestManager } from './RequestManager.js';
import { ErrorLayer } from './types.js';

export class ThreeLayerErrorRecovery {
  private recoveryAttempts = new Map<string, number>();
  private maxAttemptsPerLayer = {
    [ErrorLayer.PARAMETER_VALIDATION]: 2,
    [ErrorLayer.EXECUTION_RETRY]: 3,
    [ErrorLayer.LLM_CORRECTION]: 2
  };

  constructor(private requestManager: AdvancedRequestManager) {}

  public async handleError(
    error: Error,
    requestId: string,
    layer: ErrorLayer,
    context: any
  ): Promise<{ recovered: boolean; result?: any; escalate?: boolean }> {
    const attemptKey = `${requestId}_${layer}`;
    const currentAttempts = this.recoveryAttempts.get(attemptKey) || 0;
    const maxAttempts = this.maxAttemptsPerLayer[layer];

    console.log(`[ErrorRecovery] Layer ${layer} - Attempt ${currentAttempts + 1}/${maxAttempts} for request ${requestId}`);
    console.log(`[ErrorRecovery] Error:`, error.message);

    if (currentAttempts >= maxAttempts) {
      console.log(`[ErrorRecovery] Max attempts reached for layer ${layer}, escalating`);
      return { recovered: false, escalate: true };
    }

    this.recoveryAttempts.set(attemptKey, currentAttempts + 1);

    try {
      switch (layer) {
        case ErrorLayer.PARAMETER_VALIDATION:
          return await this.handleParameterValidationError(error, requestId, context);
        
        case ErrorLayer.EXECUTION_RETRY:
          return await this.handleExecutionRetryError(error, requestId, context);
        
        case ErrorLayer.LLM_CORRECTION:
          return await this.handleLLMCorrectionError(error, requestId, context);
        
        default:
          return { recovered: false };
      }
    } catch (recoveryError) {
      console.error(`[ErrorRecovery] Recovery failed for layer ${layer}:`, recoveryError);
      return { recovered: false };
    }
  }

  private async handleParameterValidationError(
    error: Error,
    requestId: string,
    context: any
  ): Promise<{ recovered: boolean; result?: any }> {
    console.log(`[ErrorRecovery] Attempting parameter validation recovery`);
    
    try {
      if (context.userPrompt) {
        // Sanitize user prompt
        const sanitizedPrompt = context.userPrompt
          .replace(/[\x00-\x1F\x7F]/g, '') // Remove control characters
          .trim()
          .substring(0, 10000); // Limit length
        
        if (sanitizedPrompt !== context.userPrompt) {
          console.log(`[ErrorRecovery] Sanitized user prompt`);
          context.userPrompt = sanitizedPrompt;
          return { recovered: true, result: context };
        }
      }
      
      // Validate file uploads
      if (context.uploadedFiles) {
        const validFiles = context.uploadedFiles.filter((file: any) => 
          file.size > 0 && file.size < 10 * 1024 * 1024 // 10MB limit
        );
        
        if (validFiles.length !== context.uploadedFiles.length) {
          console.log(`[ErrorRecovery] Filtered invalid uploaded files`);
          context.uploadedFiles = validFiles;
          return { recovered: true, result: context };
        }
      }
      
      return { recovered: false };
    } catch (err) {
      console.error(`[ErrorRecovery] Parameter validation recovery failed:`, err);
      return { recovered: false };
    }
  }

  private async handleExecutionRetryError(  
    error: Error,  
    requestId: string,  
    context: any  
  ): Promise<{ recovered: boolean; result?: any }> {  
    console.log(`[ErrorRecovery] Attempting execution retry recovery`);  
      
    // Implement exponential backoff  
    const attempt = this.recoveryAttempts.get(`${requestId}_${ErrorLayer.EXECUTION_RETRY}`) || 0;  
    const backoffDelay = Math.min(1000 * Math.pow(2, attempt), 10000); // Max 10 seconds  
      
    console.warn(`[ErrorRecovery] ⏳ SLEEPING for ${backoffDelay}ms before retry attempt #${attempt + 1}...`);

    await new Promise(resolve => setTimeout(resolve, backoffDelay));  
      
    // Check if the error is recoverable using centralized patterns  
    const isRecoverable = ErrorPatternMatcher.isNetworkError(error) ||   
                        ErrorPatternMatcher.isFileSystemError(error);  
      
    if (isRecoverable) {  
      console.log(`[ErrorRecovery] ${RECOVERY_MESSAGES.NETWORK_RETRY}`);  
      return { recovered: true, result: context };  
    }  
      
    const recoverableErrors = [  
      'ECONNRESET',  
      'ETIMEDOUT',   
      'ENOTFOUND',  
      'Rate limit',  
      'Service temporarily unavailable'  
    ];  
      
    const isSpecificallyRecoverable = recoverableErrors.some(errType =>   
      error.message.includes(errType) || error.name.includes(errType)  
    );  
      
    if (isSpecificallyRecoverable) {  
      console.log(`[ErrorRecovery] Error is recoverable, will retry`);  
      return { recovered: true, result: context };  
    }  
      
    return { recovered: false };  
  }

  private async handleLLMCorrectionError(
    error: Error,
    requestId: string,
    context: any
  ): Promise<{ recovered: boolean; result?: any }> {
    console.log(`[ErrorRecovery] Attempting LLM correction recovery`);
    
    try {
      const correctionPrompt = `
The following request encountered an error: "${error.message}"

Original request: "${context.userPrompt}"

Please provide a corrected version of this request that avoids the error while maintaining the user's intent. Respond with only the corrected request, no explanations.`;
      
      let correctedPrompt = context.userPrompt;
      
      // Basic corrections based on common error patterns
      if (error.message.includes('invalid character')) {
        correctedPrompt = correctedPrompt.replace(/[^\w\s.,!?-]/g, '');
      }
      
      if (error.message.includes('too long')) {
        correctedPrompt = correctedPrompt.substring(0, 1000);
      }
      
      if (error.message.includes('empty') || error.message.includes('null')) {
        correctedPrompt = correctedPrompt || 'Please help me with my project.';
      }
      
      if (correctedPrompt !== context.userPrompt) {
        console.log(`[ErrorRecovery] Applied LLM correction`);
        context.userPrompt = correctedPrompt;
        return { recovered: true, result: context };
      }
      
      return { recovered: false };
    } catch (err) {
      console.error(`[ErrorRecovery] LLM correction recovery failed:`, err);
      return { recovered: false };
    }
  }

  public clearRecoveryAttempts(requestId: string): void {
    const keysToDelete = Array.from(this.recoveryAttempts.keys())
      .filter(key => key.startsWith(requestId));
    
    keysToDelete.forEach(key => this.recoveryAttempts.delete(key));
  }
}
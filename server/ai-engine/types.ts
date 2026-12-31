import { WebSocket } from 'ws';

export interface RequestContext {
  id: string;
  sessionId: string;
  startTime: number;
  abortController: AbortController;
  status: 'initializing' | 'processing' | 'streaming' | 'completed' | 'error' | 'cancelled';
  errorCount: number;
  retryAttempts: number;
  lastActivity: number;
  metadata: {
    userPrompt: string;
    projectId?: string;
    uploadedFiles?: any[]; // using any for multer/custom file object compatibility
    clientInfo?: any;
    buildDetected?: boolean;
    buildSucceeded?: boolean;
    lastBuildFailure?: string;
    sourceRevision?: number;
    verifiedSourceRevision?: number | null;
  };
  metrics: {
    processingTime: number;
    streamingTime: number;
    toolExecutions: number;
    chunksProcessed: number;
    bytesTransferred: number;
  };
}

export enum ErrorLayer {
  PARAMETER_VALIDATION = 'parameter_validation',
  EXECUTION_RETRY = 'execution_retry',
  LLM_CORRECTION = 'llm_correction'
}

export interface ErrorRecoveryContext {
  layer: ErrorLayer;
  attempt: number;
  maxAttempts: number;
  originalError: Error;
  recoveryStrategy: 'retry' | 'fallback' | 'escalate' | 'correct';
  backoffDelay: number;
}

export interface StreamingConfig {
  chunkSize: number;
  bufferTimeout: number;
  compressionEnabled: boolean;
  realTimeUpdates: boolean;
  progressTracking: boolean;
}

export interface WebSocketMessage {
  type: 'request_status' | 'stream_chunk' | 'tool_execution' | 'error' | 'metrics';
  requestId: string;
  sessionId: string;
  data: any;
  timestamp: number;
}

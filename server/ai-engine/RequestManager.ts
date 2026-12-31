import { EventEmitter } from 'events';
import { WebSocket } from 'ws';
import { sendToSession } from '../services/SocketManager.js';
import { RequestContext, WebSocketMessage, StreamingConfig } from './types.js';
import { generationRequestId } from './request-identity.js';

export class AdvancedRequestManager extends EventEmitter {
  private activeRequests = new Map<string, RequestContext>();
  private requestCounter = 0;
  private globalMetrics = {
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    averageProcessingTime: 0,
    totalErrorsRecovered: 0
  };
  private streamingConfig: StreamingConfig;
  private wsConnections = new Set<WebSocket>();

  constructor(streamingConfig?: Partial<StreamingConfig>) {
    super();
    this.streamingConfig = {
      chunkSize: 1024,
      bufferTimeout: 100,
      compressionEnabled: true,
      realTimeUpdates: true,
      progressTracking: true,
      ...streamingConfig
    };

    // Setup cleanup interval
    setInterval(() => this.cleanupStaleRequests(), 60000); // Every minute
    
    console.log('[AdvancedRequestManager] Initialized with enhanced capabilities');
  }

  public addWebSocketConnection(ws: WebSocket): void {
    this.wsConnections.add(ws);
    ws.on('close', () => this.wsConnections.delete(ws));
  }

  public createRequest(
    sessionId: string,
    userPrompt: string,
    projectId?: string,
    uploadedFiles?: any[],
    clientInfo?: any,
    clientRequestId?: string,
  ): RequestContext {
    const requestId = generationRequestId(
      clientRequestId,
      `req_${++this.requestCounter}_${Date.now()}`,
      (candidate) => this.activeRequests.has(candidate),
    );
    const context: RequestContext = {
      id: requestId,
      sessionId,
      startTime: Date.now(),
      abortController: new AbortController(),
      status: 'initializing',
      errorCount: 0,
      retryAttempts: 0,
      lastActivity: Date.now(),
      metadata: {
        userPrompt,
        projectId,
        uploadedFiles,
        clientInfo
      },
      metrics: {
        processingTime: 0,
        streamingTime: 0,
        toolExecutions: 0,
        chunksProcessed: 0,
        bytesTransferred: 0
      }
    };

    this.activeRequests.set(requestId, context);
    this.globalMetrics.totalRequests++;

    console.log(`[AdvancedRequestManager] Created request ${requestId} for session ${sessionId}`);
    
    this.emit('request_created', context);
    
    sendToSession(sessionId, {
      type: 'request_status',
      requestId,
      data: { status: 'initializing' },
      timestamp: Date.now()
    });

    return context;
  }

  public updateRequestStatus(requestId: string, status: RequestContext['status'], metadata?: any): void {
    const context = this.activeRequests.get(requestId);
    if (!context) return;

    context.status = status;
    context.lastActivity = Date.now();
    
    if (metadata) {
      context.metadata = { ...context.metadata, ...metadata };
    }

    this.emit('request_status_changed', context);
    sendToSession(context.sessionId, {
      type: 'request_status',
      requestId,
      data: { status, metadata },
      timestamp: Date.now()
    });
  }

  public updateRequestMetrics(requestId: string, metrics: Partial<RequestContext['metrics']>): void {
    const context = this.activeRequests.get(requestId);
    if (!context) return;

    context.metrics = { ...context.metrics, ...metrics };
    context.lastActivity = Date.now();

    sendToSession(context.sessionId, {
      type: 'metrics',
      requestId,
      data: context.metrics,
      timestamp: Date.now()
    });
  }

  public completeRequest(requestId: string, success: boolean): void {
    const context = this.activeRequests.get(requestId);
    if (!context) return;

    context.status = success ? 'completed' : 'error';
    context.metrics.processingTime = Date.now() - context.startTime;

    if (success) {
      this.globalMetrics.successfulRequests++;
    } else {
      this.globalMetrics.failedRequests++;
    }

    // Update average processing time
    const totalCompleted = this.globalMetrics.successfulRequests + this.globalMetrics.failedRequests;
    if (totalCompleted > 0) {
      this.globalMetrics.averageProcessingTime =
        (this.globalMetrics.averageProcessingTime * (totalCompleted - 1) + context.metrics.processingTime) / totalCompleted;
    } else {
      this.globalMetrics.averageProcessingTime = context.metrics.processingTime;
    }

    this.emit('request_completed', context);
    
    // Keep completed requests for a short time for metrics
    setTimeout(() => {
      this.activeRequests.delete(requestId);
    }, 300000); // 5 minutes

    console.log(`[AdvancedRequestManager] Request ${requestId} completed: ${success ? 'SUCCESS' : 'FAILED'}`);
  }

  public getRequest(requestId: string): RequestContext | undefined {
    return this.activeRequests.get(requestId);
  }

  public getActiveRequests(): RequestContext[] {
    return Array.from(this.activeRequests.values()).filter(req =>
      req.status !== 'completed' && req.status !== 'error' && req.status !== 'cancelled'
    );
  }

  public getGlobalMetrics() {
    return { ...this.globalMetrics };
  }

  private cleanupStaleRequests(): void {
    const now = Date.now();
    const staleThreshold = 30 * 60 * 1000; // 30 minutes

    for (const [requestId, context] of this.activeRequests.entries()) {
      if (now - context.lastActivity > staleThreshold) {
        console.log(`[AdvancedRequestManager] Cleaning up stale request: ${requestId}`);
        context.abortController.abort();
        this.activeRequests.delete(requestId);
      }
    }
  }
}

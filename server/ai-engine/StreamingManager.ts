import { EventEmitter } from 'events';
import express from 'express';
import { AdvancedRequestManager } from './RequestManager.js';
import { StreamingConfig } from './types.js';
import { sendToSession } from '../services/SocketManager.js';

export class AdvancedStreamingManager extends EventEmitter {
  private activeStreams = new Map<string, any>();
  private chunkBuffers = new Map<string, any[]>();
  private streamMetrics = new Map<string, any>();

  constructor(
    private requestManager: AdvancedRequestManager,
    private config: StreamingConfig
  ) {
    super();
  }

  public async createStream(
    requestId: string,
    response: express.Response,
    options?: {
      compression?: boolean;
      realTime?: boolean;
      progressTracking?: boolean;
    }
  ): Promise<(data: any) => void> {
    const streamConfig = {
      compression: options?.compression ?? this.config.compressionEnabled,
      realTime: options?.realTime ?? this.config.realTimeUpdates,
      progressTracking: options?.progressTracking ?? this.config.progressTracking
    };

    // Setup SSE headers
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Cache-Control'
    });

    // Initialize stream tracking
    this.activeStreams.set(requestId, {
      response,
      config: streamConfig,
      startTime: Date.now(),
      chunkCount: 0,
      bytesTransferred: 0
    });

    this.chunkBuffers.set(requestId, []);
    this.streamMetrics.set(requestId, {
      startTime: Date.now(),
      chunksProcessed: 0,
      bytesTransferred: 0,
      averageChunkSize: 0,
      streamingRate: 0
    });

    console.log(`[AdvancedStreaming] Stream created for request ${requestId}`);

    // Return the sendData function
    return (data: any) => this.sendStreamData(requestId, data);
  }

  private sendStreamData(requestId: string, data: any): void {
    const stream = this.activeStreams.get(requestId);
    if (!stream) return;

    try {
      // Process data based on configuration
      let processedData = data;
      
      if (stream.config.compression && typeof data.content === 'string') {
        // Simple compression - remove extra whitespace
        processedData = {
          ...data,
          content: data.content.replace(/\s+/g, ' ').trim()
        };
      }

      // Add metadata if progress tracking is enabled
      if (stream.config.progressTracking) {
        processedData = {
          ...processedData,
          metadata: {
            requestId,
            chunkIndex: stream.chunkCount,
            timestamp: Date.now(),
            streamingTime: Date.now() - stream.startTime,
            ...data.metadata // Preserve original metadata
          }
        };
      }

      const jsonData = JSON.stringify(processedData);
      const dataSize = Buffer.byteLength(jsonData, 'utf8');

      // Update metrics
      stream.chunkCount++;
      stream.bytesTransferred += dataSize;
      
      const metrics = this.streamMetrics.get(requestId);
      if (metrics) {
        metrics.chunksProcessed++;
        metrics.bytesTransferred += dataSize;
        metrics.averageChunkSize = metrics.bytesTransferred / metrics.chunksProcessed;
        const elapsedTimeInSeconds = (Date.now() - metrics.startTime) / 1000;
        metrics.streamingRate = elapsedTimeInSeconds > 0 ? metrics.bytesTransferred / elapsedTimeInSeconds : 0;
      }

      // Send data via SSE
      stream.response.write(`data: ${jsonData}\n\n`);

      // Update request metrics
      this.requestManager.updateRequestMetrics(requestId, {
        chunksProcessed: stream.chunkCount,
        bytesTransferred: stream.bytesTransferred
      });

      // Send data via WebSocket
      const requestContext = this.requestManager.getRequest(requestId);
      if (requestContext) {
          sendToSession(requestContext.sessionId, {
              type: 'stream_chunk',
              requestId: requestId,
              data: processedData,
              timestamp: Date.now()
          });
      }

    } catch (error) {
      console.error(`[AdvancedStreaming] Error sending stream data for request ${requestId}:`, error);
    }
  }

  public endStream(requestId: string): void {
    const stream = this.activeStreams.get(requestId);
    if (!stream) return;

    try {
      // Send final metrics
      const metrics = this.streamMetrics.get(requestId);
      if (metrics) {
        stream.response.write(`data: ${JSON.stringify({
          type: 'stream_metrics',
          metrics: {
            ...metrics,
            totalTime: Date.now() - metrics.startTime
          }
        })}\n\n`);
      }

      // Send done signal
      stream.response.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
      stream.response.end();

      console.log(`[AdvancedStreaming] Stream ended for request ${requestId} - ${stream.chunkCount} chunks, ${stream.bytesTransferred} bytes`);

    } catch (error) {
      console.error(`[AdvancedStreaming] Error ending stream for request ${requestId}:`, error);
    } finally {
      // Cleanup
      this.activeStreams.delete(requestId);
      this.chunkBuffers.delete(requestId);
      this.streamMetrics.delete(requestId);
    }
  }
}
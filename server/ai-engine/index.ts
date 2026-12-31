// File: server/ai-engine/index.ts
import { AdvancedRequestManager } from './RequestManager.js';
import { ThreeLayerErrorRecovery } from './ErrorRecovery.js';
import { AdvancedStreamingManager } from './StreamingManager.js';

// Global instances
export const advancedRequestManager = new AdvancedRequestManager();
export const errorRecovery = new ThreeLayerErrorRecovery(advancedRequestManager);
export const streamingManager = new AdvancedStreamingManager(advancedRequestManager, {
  chunkSize: 1024,
  bufferTimeout: 100,
  compressionEnabled: true,
  realTimeUpdates: true,
  progressTracking: true
});

// Map to track active abort controllers
export const activeRequests = new Map<string, AbortController>();

// Re-export classes and types
export * from './types.js';
export * from './RequestManager.js';
export * from './ErrorRecovery.js';
export * from './StreamingManager.js';
export * from './Orchestrator.js';
export * from './StreamHandler.js'; // ✅ Added
import type { BuilderClient } from "./client";
import { MockBuilderClient } from "./mock-client";
import { ProductionBuilderClient, ServerMockBuilderClient } from "./server-client";

/**
 * Single transport selection point. The browser-only simulator, temporary
 * server mock, and existing Web-App backend all publish the same snapshot
 * contract, so the hook and Builder UI remain transport-independent.
 */
export function createBuilderClient(projectId: string): BuilderClient {
  if (process.env.NEXT_PUBLIC_BUILDER_BACKEND === "server-mock") {
    return new ServerMockBuilderClient(projectId);
  }
  if (process.env.NEXT_PUBLIC_BUILDER_BACKEND === "browser-mock") {
    return new MockBuilderClient(projectId);
  }
  return new ProductionBuilderClient(projectId);
}

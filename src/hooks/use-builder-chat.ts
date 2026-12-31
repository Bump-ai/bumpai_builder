"use client";

import * as React from "react";
import type { SendBuilderMessageInput } from "@/types";
import { createBuilderClient } from "@/lib/builder/create-client";
import { emptyMockSnapshot } from "@/lib/builder/mock-store";
import type { BuilderClient } from "@/lib/builder/client";

export function useBuilderChat(projectId: string) {
  const clientRef = React.useRef<BuilderClient | null>(null);
  const [snapshot, setSnapshot] = React.useState(() => {
    const initial = emptyMockSnapshot(projectId);
    return process.env.NEXT_PUBLIC_BUILDER_BACKEND !== "browser-mock"
      ? {
          ...initial,
          historyLoaded: false,
          connectionStatus: "connecting" as const,
          podStatus: "stopped" as const,
        }
      : initial;
  });

  React.useEffect(() => {
    const client = createBuilderClient(projectId);
    clientRef.current = client;
    const unsubscribe = client.subscribe(() => setSnapshot(client.getSnapshot()));

    return () => {
      unsubscribe();
      client.dispose();
      if (clientRef.current === client) clientRef.current = null;
    };
  }, [projectId]);

  const send = React.useCallback((input: SendBuilderMessageInput) => {
    clientRef.current?.generate(input);
  }, []);

  const submitPlanAnswers = React.useCallback((answers: Record<string, string>) => {
    clientRef.current?.submitPlanAnswers(answers);
  }, []);
  const revisePlan = React.useCallback((instruction: string) => {
    clientRef.current?.revisePlan(instruction);
  }, []);
  const approvePlan = React.useCallback(() => {
    clientRef.current?.approvePlan();
  }, []);
  const skipPlan = React.useCallback(() => {
    clientRef.current?.skipPlan();
  }, []);

  const stop = React.useCallback(() => {
    clientRef.current?.cancel();
  }, []);
  const startPreview = React.useCallback(() => clientRef.current?.startPreview?.() ?? false, []);

  const clear = React.useCallback(() => {
    clientRef.current?.clearConversation();
  }, []);

  return {
    snapshot,
    messages: snapshot.messages,
    files: snapshot.files,
    fileTree: snapshot.fileTree ?? [],
    fileTreeVersion: snapshot.fileTreeVersion ?? 0,
    fileContentVersions: snapshot.fileContentVersions,
    references: snapshot.references,
    preview: snapshot.preview,
    projectStatus: snapshot.projectStatus,
    connectionStatus: snapshot.connectionStatus,
    podStatus: snapshot.podStatus,
    hasSuccessfulBuild: snapshot.hasSuccessfulBuild,
    previewMode: snapshot.previewMode,
    staticPreviewUrl: snapshot.staticPreviewUrl,
    livePreviewUrl: snapshot.livePreviewUrl,
    isServerRestarting: snapshot.isServerRestarting,
    buildDetected: snapshot.buildDetected,
    tasks: snapshot.tasks ?? [],
    creditsBalance: snapshot.creditsBalance,
    creditsConsumed: snapshot.creditsConsumed,
    usageMetrics: snapshot.usageMetrics,
    eventLog: snapshot.eventLog ?? [],
    mode: snapshot.mode ?? "build",
    planState: snapshot.planState,
    phase: snapshot.phase,
    error: snapshot.error,
    isLoading: snapshot.activeRequestId !== null,
    send,
    submitPlanAnswers,
    revisePlan,
    approvePlan,
    skipPlan,
    stop,
    startPreview,
    clear,
  };
}

export const MAX_CONSECUTIVE_BUILD_ONLY_ACTIONS = 3;

interface NamedToolCall {
  name?: string;
}

export function isBuildOnlyToolTurn(toolCalls: NamedToolCall[]): boolean {
  return toolCalls.length > 0 && toolCalls.every((toolCall) => toolCall.name === 'build_project');
}

export function nextConsecutiveBuildOnlyActionCount(
  currentCount: number,
  toolCalls: NamedToolCall[],
): number {
  return isBuildOnlyToolTurn(toolCalls) ? currentCount + 1 : 0;
}

export function shouldStopRepeatedBuildOnlyTurn(
  completedBuildOnlyActions: number,
  toolCalls: NamedToolCall[],
): boolean {
  return (
    completedBuildOnlyActions >= MAX_CONSECUTIVE_BUILD_ONLY_ACTIONS &&
    isBuildOnlyToolTurn(toolCalls)
  );
}

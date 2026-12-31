"use client";
/** Provision Bump AI Database through authorized agent tools only when the app needs it. */
export function useInitialBuildBackend(_projectId: string, _enabled: boolean): {
  status: 'checking' | 'build' | 'connect'; connectionUpdated: (state: unknown) => void; continueWithoutDatabase: () => void;
} {
  return { status: 'build', connectionUpdated: () => {}, continueWithoutDatabase: () => {} };
}

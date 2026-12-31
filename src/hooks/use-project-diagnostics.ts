"use client";

import { useEffect, useState } from 'react';
import { getProjectDiagnostics, type ProjectDiagnostics } from '@/lib/api/builder';

/** One bounded request at a time; the runner caches checks by source revision. */
export function useProjectDiagnostics(projectId: string, enabled: boolean) {
  const [diagnostics, setDiagnostics] = useState<ProjectDiagnostics | null>(null);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    setDiagnostics(null);
    if (!enabled) return;
    const poll = async () => {
      try {
        if (document.visibilityState !== 'hidden') {
          const next = await getProjectDiagnostics(projectId);
          if (!cancelled) setDiagnostics(next);
        }
      } catch { /* A transport failure is not proof the generated app is broken. */ }
      finally { if (!cancelled) timer = setTimeout(poll, 5000); }
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [projectId, enabled]);
  return diagnostics;
}

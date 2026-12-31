"use client";

import * as React from "react";
import { useUser } from "@auth0/nextjs-auth0/client";
import type { Profile } from "@/types";
import { syncMyProfile } from "@/lib/api/profiles";

interface ProfileContextValue {
  profile: Profile | null;
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

const ProfileContext = React.createContext<ProfileContextValue | null>(null);

export function ProfileProvider({ children }: { children: React.ReactNode }) {
  const { user, isLoading: isAuthLoading } = useUser();
  const [profile, setProfile] = React.useState<Profile | null>(null);
  const [isSyncing, setIsSyncing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const syncedSubjectRef = React.useRef<string | null>(null);

  const refresh = React.useCallback(async () => {
    if (!user) {
      setProfile(null);
      syncedSubjectRef.current = null;
      return;
    }

    const subject = user.sub ?? user.email ?? "authenticated";
    setIsSyncing(true);
    setError(null);
    try {
      const nextProfile = await syncMyProfile(user);
      setProfile(nextProfile);
      syncedSubjectRef.current = subject;
    } catch {
      setError("We couldn't load your profile.");
      setProfile(null);
      // Mark this login as attempted so a failed request does not create an
      // automatic render/retry loop. Manual refresh can still retry it.
      syncedSubjectRef.current = subject;
    } finally {
      setIsSyncing(false);
    }
  }, [user]);

  React.useEffect(() => {
    if (isAuthLoading) return;
    if (!user) {
      setProfile(null);
      setError(null);
      syncedSubjectRef.current = null;
      return;
    }

    const subject = user.sub ?? user.email ?? "authenticated";
    if (syncedSubjectRef.current !== subject) void refresh();
  }, [isAuthLoading, refresh, user]);

  const authenticatedSubject = user?.sub ?? user?.email ?? (user ? "authenticated" : null);
  // Auth0 can expose `user` one render before the synchronization effect starts.
  // Treat that render as loading so dependent providers cannot race profile sync.
  const isProfileLoading =
    isAuthLoading ||
    isSyncing ||
    Boolean(authenticatedSubject && syncedSubjectRef.current !== authenticatedSubject);

  const value = React.useMemo(
    () => ({ profile, isLoading: isProfileLoading, error, refresh }),
    [profile, isProfileLoading, error, refresh],
  );

  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>;
}

export function useProfile(): ProfileContextValue {
  const ctx = React.useContext(ProfileContext);
  if (!ctx) throw new Error("useProfile must be used within a ProfileProvider");
  return ctx;
}

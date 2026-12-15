'use client';

import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';
import type { Profile } from '@/lib/types';
import { isSessionRevalidationDue, SESSION_REVALIDATION_INTERVAL_MS } from '@/lib/sessionRevalidation';

type AuthState = {
  user: SessionUser | null;
  profile: Profile | null;
  loading: boolean;
};

type SessionUser = {
  id: string;
  email: string | null;
};

const AuthContext = createContext<AuthState | undefined>(undefined);
const SESSION_REVALIDATION_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    let revalidationInFlight = false;

    const revalidateSessionIfDue = async () => {
      if (revalidationInFlight) return;
      revalidationInFlight = true;

      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const session = sessionData.session;
        if (!session) return;

        const storageKey = `auth-session-revalidated:${session.user.id}`;
        const lastRevalidation = Number(window.localStorage.getItem(storageKey) ?? 0);
        if (!isSessionRevalidationDue(lastRevalidation)) return;

        const { data: verified, error: verificationError } = await supabase.auth.getUser(session.access_token);
        if (!verificationError && verified.user?.id === session.user.id) {
          window.localStorage.setItem(storageKey, String(Date.now()));
          return;
        }

        const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession();
        if (!refreshError && refreshed.session?.user.id === session.user.id) {
          window.localStorage.setItem(storageKey, String(Date.now()));
          return;
        }

        // Keep the current UI session intact on network failures; normal Supabase refresh and
        // authenticated request retry can recover when connectivity returns.
        if (active) console.warn('Monthly session revalidation could not complete.', refreshError?.message ?? verificationError?.message);
      } catch (error) {
        if (active) console.warn('Monthly session revalidation could not complete.', error);
      } finally {
        revalidationInFlight = false;
      }
    };

    const init = async () => {
      const { data } = await supabase.auth.getSession();
      const sessionUser = data.session?.user;

      if (sessionUser) {
        setUser({
          id: sessionUser.id,
          email: sessionUser.email ?? null,
        });
        void revalidateSessionIfDue();
        return;
      }

      if (active) setLoading(false);
    };

    init();

    const { data: authListener } = supabase.auth.onAuthStateChange((_, session) => {
      if (session?.user) {
        setUser({
          id: session.user.id,
          email: session.user.email ?? null,
        });
        window.setTimeout(() => void revalidateSessionIfDue(), 0);
        return;
      }

      setUser(null);
      setProfile(null);
      setLoading(false);
    });

    const revalidationCheckTimer = window.setInterval(
      () => void revalidateSessionIfDue(),
      SESSION_REVALIDATION_CHECK_INTERVAL_MS
    );
    const revalidateWhenAppReturns = () => {
      if (document.visibilityState === 'visible') void revalidateSessionIfDue();
    };
    document.addEventListener('visibilitychange', revalidateWhenAppReturns);

    return () => {
      active = false;
      window.clearInterval(revalidationCheckTimer);
      document.removeEventListener('visibilitychange', revalidateWhenAppReturns);
      authListener?.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!user) {
      setProfile(null);
      setLoading(false);
      return;
    }

    const loadProfile = async () => {
      setLoading(true);
      const { data, error } = await supabase
        .from('profiles')
        .select('id, full_name, first_name, family, role, created_at')
        .eq('id', user.id)
        .single();

      if (!error && data) {
        setProfile(data as Profile);
      } else {
        setProfile(null);
      }

      setLoading(false);
    };

    loadProfile();
  }, [user]);

  const value = useMemo(
    () => ({
      user,
      profile,
      loading,
    }),
    [user, profile, loading]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
}

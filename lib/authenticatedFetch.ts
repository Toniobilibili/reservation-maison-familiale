import { supabase } from '@/lib/supabaseClient';

function addAuthorization(init: RequestInit, token: string): RequestInit {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  return { ...init, headers };
}

/** Sends an authenticated request and refreshes the session once if the API rejects its token. */
export async function authenticatedFetch(input: RequestInfo | URL, init: RequestInit = {}) {
  const { data, error } = await supabase.auth.getSession();
  let session = data.session;
  if (!session) {
    const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession();
    if (refreshError || !refreshed.session) {
      throw new Error(error?.message ?? 'Le chargement a échoué. Actualisez la page et réessayez.');
    }
    session = refreshed.session;
  }

  let response = await fetch(input, addAuthorization(init, session.access_token));
  if (response.status !== 401) return response;

  const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession();
  if (refreshError || !refreshed.session) return response;

  response = await fetch(input, addAuthorization(init, refreshed.session.access_token));
  return response;
}

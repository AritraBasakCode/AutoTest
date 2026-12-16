export type WebSession = {
  access_token: string
  refresh_token: string
  expires_at?: number
  expires_in?: number
  user: { id: string; email?: string }
}

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL?.replace(/\/$/, '') ?? ''
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? ''
const SESSION_KEY = 'autotest-supabase-session'
let pendingAuthFlow: 'invite' | 'recovery' | null = null

export const supabaseAuthEnabled = Boolean(SUPABASE_URL && SUPABASE_KEY)
// A hosted production site must fail closed if its Supabase public configuration is missing.
// The installed desktop companion keeps its local workspace mode.
export const supabaseAuthRequired = import.meta.env.PROD && typeof window !== 'undefined' && !window.autotest
// Desktop uses its own SQLite workspace and does not depend on hosted auth.
export const workspaceAuthEnabled = supabaseAuthEnabled && !(typeof window !== 'undefined' && Boolean(window.autotest))

function readSession(): WebSession | null {
  try {
    const value = localStorage.getItem(SESSION_KEY)
    return value ? JSON.parse(value) as WebSession : null
  } catch { return null }
}

function saveSession(session: WebSession | null): void {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    else localStorage.removeItem(SESSION_KEY)
  } catch { /* Authentication still works for this tab if storage is unavailable. */ }
}

async function authRequest<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${SUPABASE_URL}/auth/v1/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const payload = await response.json().catch(() => ({})) as { msg?: string; message?: string; error_description?: string }
  if (!response.ok) throw new Error(payload.msg ?? payload.message ?? payload.error_description ?? `Sign-in failed (${response.status}).`)
  return payload as T
}

async function consumeAuthCallback(): Promise<WebSession | null> {
  if (typeof window === 'undefined' || !window.location.hash) return null
  const params = new URLSearchParams(window.location.hash.slice(1))
  const accessToken = params.get('access_token')
  const refreshToken = params.get('refresh_token')
  if (!accessToken || !refreshToken) return null
  const type = params.get('type')
  if (type === 'invite' || type === 'recovery') pendingAuthFlow = type
  const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${accessToken}` } })
  const user = await response.json().catch(() => null) as WebSession['user'] | null
  if (!response.ok || !user?.id) throw new Error('This account link is invalid or expired. Ask the workspace owner for a fresh invitation.')
  const expiresIn = Number(params.get('expires_in') ?? 3600)
  const session: WebSession = { access_token: accessToken, refresh_token: refreshToken, expires_in: expiresIn, expires_at: Math.floor(Date.now() / 1000) + expiresIn, user }
  saveSession(session)
  window.history.replaceState({}, document.title, `${window.location.pathname}${window.location.search}`)
  return session
}

export async function signIn(email: string, password: string): Promise<WebSession> {
  const session = await authRequest<WebSession>('token?grant_type=password', { email, password })
  saveSession(session)
  return session
}

export async function signUp(email: string, password: string): Promise<WebSession | null> {
  const redirectTo = typeof window === 'undefined' ? '' : `?redirect_to=${encodeURIComponent(window.location.origin)}`
  const session = await authRequest<Partial<WebSession>>(`signup${redirectTo}`, { email, password })
  if (!session.access_token || !session.refresh_token || !session.user?.id) return null
  const authenticatedSession = session as WebSession
  saveSession(authenticatedSession)
  return authenticatedSession
}

export async function signOut(): Promise<void> {
  const session = readSession()
  // Clear the browser session first so a slow/unavailable Supabase logout
  // endpoint cannot leave the user stuck inside the workspace.
  saveSession(null)
  if (session?.access_token) {
    void fetch(`${SUPABASE_URL}/auth/v1/logout`, {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${session.access_token}` },
      keepalive: true,
    }).catch(() => undefined)
  }
}

export async function getAccessToken(): Promise<string | null> {
  const callbackSession = await consumeAuthCallback()
  if (callbackSession) return callbackSession.access_token
  const session = readSession()
  if (!session) return null
  const expiry = session.expires_at ?? (session.expires_in ? Math.floor(Date.now() / 1000) + session.expires_in : 0)
  if (expiry > Math.floor(Date.now() / 1000) + 60) return session.access_token
  if (!session.refresh_token) { saveSession(null); return null }
  try {
    const refreshed = await authRequest<WebSession>('token?grant_type=refresh_token', { refresh_token: session.refresh_token })
    saveSession(refreshed)
    return refreshed.access_token
  } catch {
    saveSession(null)
    return null
  }
}

export function cachedSession(): WebSession | null { return readSession() }
export function authLinkFlow(): 'invite' | 'recovery' | null { return pendingAuthFlow }

export async function setAccountPassword(password: string): Promise<WebSession> {
  const session = readSession()
  if (!session?.access_token) throw new Error('This account link is invalid or expired. Ask the workspace owner for a fresh invitation.')
  const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    method: 'PATCH',
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  })
  const data = await response.json().catch(() => ({})) as { msg?: string; message?: string; error_description?: string }
  if (!response.ok) throw new Error(data.msg ?? data.message ?? data.error_description ?? 'Could not set the account password.')
  pendingAuthFlow = null
  return session
}

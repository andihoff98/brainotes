import { derived, get, writable } from 'svelte/store';
import { browser } from '$app/environment';
import type { Auth } from '$lib/sync/remote';

// the sync server is the pocketbase deployed with the app, under the same address.
// only the sign in of this browser is stored, never part of the preferences
const STORAGE_KEY = 'brainotes-sync';

export const SYNC_SERVER = browser ? location.origin : '';

export interface SyncConfig {
  auth: Auth | null;
}

// what the runner works with: server is empty where the app runs without one
export interface SyncSetup {
  server: string;
  auth: Auth | null;
}

// off: no sync server with this copy of the app. signedOut: a server, but no account here
export type SyncStatus = 'off' | 'signedOut' | 'idle' | 'syncing' | 'offline' | 'error';

function isAuth(value: unknown): value is Auth {
  if (!value || typeof value !== 'object') return false;
  const a = value as Record<string, unknown>;
  return typeof a.token === 'string' && typeof a.userId === 'string' && typeof a.email === 'string';
}

export function parseSyncConfig(raw: string | null): SyncConfig {
  try {
    const stored = JSON.parse(raw ?? '{}');
    return { auth: isAuth(stored?.auth) ? stored.auth : null };
  } catch {
    return { auth: null };
  }
}

function createSyncConfig() {
  const store = writable<SyncConfig>(parseSyncConfig(browser ? localStorage.getItem(STORAGE_KEY) : null));
  if (browser) {
    // signing in or out in one tab does it in all of them
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY) store.set(parseSyncConfig(e.newValue));
    });
  }
  return {
    subscribe: store.subscribe,
    set(config: SyncConfig) {
      store.set(config);
      if (!browser) return;
      try {
        if (config.auth) localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
        else localStorage.removeItem(STORAGE_KEY);
      } catch {}
    }
  };
}

export const syncConfig = createSyncConfig();
// null until it is known whether a sync server answers at this address
export const syncAvailable = writable<boolean | null>(null);

export const syncSetup = derived([syncAvailable, syncConfig], ([available, config]): SyncSetup => ({
  server: available ? SYNC_SERVER : '',
  auth: config.auth
}));

export const syncStatus = writable<SyncStatus>('off');
// why it is offline or failed, for the account page
export const syncMessage = writable('');
export const lastSynced = writable<number | null>(null);

// the static copy of the app has no /api, a deploy with pocketbase answers its health check.
// a tab that can not reach anything keeps syncing when it was signed in, it is offline
export async function checkSyncServer(): Promise<boolean> {
  if (!browser) return false;
  let available: boolean;
  try {
    const response = await fetch(`${SYNC_SERVER}/api/health`, { cache: 'no-store' });
    const body = response.ok ? await response.json().catch(() => null) : null;
    available = body?.code === 200;
  } catch {
    available = get(syncConfig).auth !== null;
  }
  syncAvailable.set(available);
  return available;
}

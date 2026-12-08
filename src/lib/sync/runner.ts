// keeps the library in step with the sync server. one tab does the work, it holds a
// web lock; the others tell it when they saved and hear from it what came in

import { get } from 'svelte/store';
import { database, resetSync } from '$lib/storage/db';
import {
  checkSyncServer,
  lastSynced,
  syncConfig,
  syncMessage,
  syncSetup,
  syncStatus,
  type SyncSetup,
  type SyncStatus
} from '$lib/stores/sync';
import type { Conflict } from './apply';
import { Engine, isSignedOut, isTransient, type Report } from './engine';

export interface SyncHooks {
  // the library list changed under the tabs
  libraryChanged: () => void;
  // something came for this notebook, the tab that has it open takes it in
  arrived: (notebookId: string) => void;
  // the notebook open in this tab, empty when none is
  openHere: () => string;
  conflicts: (list: Conflict[]) => void;
}

type Message =
  | { type: 'saved' }
  | { type: 'now' }
  | { type: 'library' }
  | { type: 'arrived'; notebookId: string }
  | { type: 'status'; status: SyncStatus; message: string; last: number | null };

const LOCK = 'brainotes-sync';
const AFTER_SAVE = 3000;
const EVERY = 60_000;
const BACKOFF_MAX = 5 * 60_000;
// a token lasts days on the server, using the app keeps it fresh
const REFRESH_EVERY = 24 * 60 * 60_000;

let channel: BroadcastChannel | null = null;
let hooks: SyncHooks | null = null;
let leader: Leader | null = null;

function post(message: Message) {
  channel?.postMessage(message);
}

function setStatus(status: SyncStatus, message = '', last: number | null = get(lastSynced)) {
  syncStatus.set(status);
  syncMessage.set(message);
  lastSynced.set(last);
  if (leader) post({ type: 'status', status, message, last });
}

function onMessage(message: Message) {
  switch (message.type) {
    case 'saved':
      leader?.soon(AFTER_SAVE);
      break;
    case 'now':
      leader?.soon(0);
      break;
    case 'library':
      hooks?.libraryChanged();
      break;
    case 'arrived':
      hooks?.arrived(message.notebookId);
      break;
    case 'status':
      syncStatus.set(message.status);
      syncMessage.set(message.message);
      lastSynced.set(message.last);
      break;
  }
}

// the web locks show what every tab has open. a page that is not a secure context
// (plain http on a network address, a phone on pnpm dev) has none: there every tab
// syncs for itself and keeps its own open notebook out of the way
async function isOpenAnywhere(notebookId: string): Promise<boolean> {
  if (hooks?.openHere() === notebookId) return true;
  if (typeof navigator === 'undefined' || !navigator.locks?.query) return false;
  const state = await navigator.locks.query();
  return (state.held ?? []).some((lock) => lock.name === `brainotes-notebook-${notebookId}`);
}

class Leader {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private failures = 0;
  private engine: Engine | null = null;
  private remote: import('./pocketbase').PocketBaseRemote | null = null;
  private refreshedAt = 0;
  private unsubscribe: (() => void) | null = null;
  private config: SyncSetup = { server: '', auth: null };
  private offConfig: () => void;
  private interval: ReturnType<typeof setInterval>;

  constructor() {
    this.offConfig = syncSetup.subscribe((config) => void this.configure(config));
    this.interval = setInterval(() => {
      if (Date.now() - this.refreshedAt > REFRESH_EVERY) void this.refresh();
      this.soon(0);
    }, EVERY);
    window.addEventListener('online', this.online);
  }

  private online = () => this.soon(0);

  stop() {
    this.offConfig();
    clearInterval(this.interval);
    window.removeEventListener('online', this.online);
    if (this.timer) clearTimeout(this.timer);
    this.unsubscribe?.();
    this.engine = null;
    this.remote = null;
  }

  private async configure(config: SyncSetup) {
    if (config.server === this.config.server && config.auth?.token === this.config.auth?.token) return;
    const sameAccount = config.server === this.config.server && config.auth?.userId === this.config.auth?.userId;
    this.config = config;
    if (sameAccount && this.engine && config.auth) {
      this.remote?.useAuth(config.auth);
      return;
    }
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.engine = null;
    this.remote = null;
    if (!config.server) return setStatus('off');
    if (!config.auth) return setStatus('signedOut');
    const auth = config.auth;
    try {
      // the library of this browser belongs to the account that signed in last
      const db = await database();
      if ((await db.get('meta', 'userId')) !== auth.userId) await resetSync(auth.userId);
    } catch (err) {
      console.error(err);
      return setStatus('error', 'The browser storage could not be read');
    }
    let sdk: typeof import('./pocketbase');
    try {
      sdk = await import('./pocketbase');
    } catch {
      return setStatus('offline', 'The sync code could not be loaded');
    }
    // signed out or another server while it loaded
    if (this.config !== config) return;
    const remote = new sdk.PocketBaseRemote(config.server, auth);
    this.remote = remote;
    this.engine = new Engine(remote, {
      isOpen: isOpenAnywhere,
      arrived: (notebookId) => {
        post({ type: 'arrived', notebookId });
        hooks?.arrived(notebookId);
      }
    });
    this.unsubscribe = remote.subscribe(['notebooks', 'pages', 'assets'], () => this.soon(500));
    this.failures = 0;
    setStatus('idle', '', null);
    void this.refresh();
    this.soon(0);
  }

  // the new token goes to brainotes-sync, every tab and the engine take it from there
  private async refresh() {
    const { server, auth } = this.config;
    if (!server || !auth) return;
    this.refreshedAt = Date.now();
    try {
      const { refreshAuth } = await import('./pocketbase');
      const fresh = await refreshAuth(server, auth);
      if (get(syncConfig).auth?.token === auth.token) syncConfig.set({ auth: fresh });
    } catch (err) {
      if (isSignedOut(err)) this.signedOut();
    }
  }

  private signedOut() {
    syncConfig.set({ auth: null });
    setStatus('signedOut', 'The account needs to sign in again');
  }

  soon(delay: number) {
    if (!this.engine) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, delay);
  }

  private async run() {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const engine = this.engine;
    if (!engine) return;
    this.running = (async () => {
      setStatus('syncing');
      try {
        const report = await engine.round();
        if (engine !== this.engine) return;
        this.failures = 0;
        this.tell(report);
        setStatus('idle', '', Date.now());
      } catch (err) {
        if (engine !== this.engine) return;
        if (isSignedOut(err)) return this.signedOut();
        this.failures++;
        const wait = Math.min(BACKOFF_MAX, 5000 * 2 ** (this.failures - 1));
        if (isTransient(err)) setStatus('offline', err instanceof Error ? err.message : '');
        else {
          console.error(err);
          setStatus('error', err instanceof Error ? err.message : 'The sync failed');
        }
        this.soon(wait);
      }
    })();
    try {
      await this.running;
    } finally {
      this.running = null;
    }
    if (this.again) {
      this.again = false;
      this.soon(0);
    }
  }

  private tell(report: Report) {
    if (report.notebooks.size > 0) {
      post({ type: 'library' });
      hooks?.libraryChanged();
    }
    // told once, in this tab
    if (report.conflicts.length > 0) hooks?.conflicts(report.conflicts);
  }
}

// every tab calls this once. the tab that gets the lock syncs until it closes
export function startSync(given: SyncHooks): () => void {
  hooks = given;
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(LOCK);
    channel.onmessage = (e) => onMessage(e.data as Message);
  }
  void checkSyncServer().then((available) => {
    // pnpm dev signs in with a dev account by itself, builds never have this
    if (import.meta.env.DEV && available && !get(syncConfig).auth) void import('./dev-login').then((m) => m.devSignIn());
  });
  // another tab's account changes show here too, while that tab syncs
  const offConfig = syncSetup.subscribe((c) => {
    if (leader) return;
    const now = get(syncStatus);
    syncStatus.set(!c.server ? 'off' : !c.auth ? 'signedOut' : now === 'off' || now === 'signedOut' ? 'idle' : now);
  });

  let release: (() => void) | null = null;
  const lead = () => {
    leader = new Leader();
    return new Promise<void>((resolve) => (release = resolve));
  };
  if (typeof navigator !== 'undefined' && navigator.locks) {
    void navigator.locks.request(LOCK, lead).catch(() => {});
  } else {
    void lead();
  }

  const visible = () => {
    if (document.visibilityState === 'visible') syncNow();
  };
  document.addEventListener('visibilitychange', visible);

  return () => {
    document.removeEventListener('visibilitychange', visible);
    offConfig();
    leader?.stop();
    leader = null;
    (release as (() => void) | null)?.();
    channel?.close();
    channel = null;
    hooks = null;
  };
}

// the open notebook was written, the server should hear of it soon
export function syncSaved() {
  if (leader) leader.soon(AFTER_SAVE);
  else post({ type: 'saved' });
}

export function syncNow() {
  if (leader) leader.soon(0);
  else post({ type: 'now' });
}

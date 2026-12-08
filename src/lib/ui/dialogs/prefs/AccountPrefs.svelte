<script lang="ts">
  import Field from '../../Field.svelte';
  import { syncNow } from '$lib/sync/runner';
  import { lastSynced, SYNC_SERVER, syncAvailable, syncConfig, syncMessage, syncStatus, type SyncStatus } from '$lib/stores/sync';

  let email = $state('');
  let password = $state('');
  let busy = $state(false);
  let problem = $state('');

  const STATUS: Record<SyncStatus, string> = {
    off: 'Off',
    signedOut: 'Not signed in',
    idle: 'Up to date',
    syncing: 'Syncing...',
    offline: 'Offline, it tries again',
    error: 'Sync failed'
  };

  function since(at: number | null): string {
    if (!at) return '';
    return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  async function signIn() {
    if (!email.trim() || !password) return;
    busy = true;
    problem = '';
    try {
      const sdk = await import('$lib/sync/pocketbase');
      const auth = await sdk.signIn(SYNC_SERVER, email.trim(), password);
      syncConfig.set({ auth });
      password = '';
    } catch (err) {
      const status = (err as { status?: number }).status;
      problem = status === 400 ? 'The email or the password is wrong' : err instanceof Error ? err.message : 'That did not work';
    } finally {
      busy = false;
    }
  }

  function signOut() {
    syncConfig.set({ auth: null });
  }

  function onkeydown(e: KeyboardEvent) {
    // the editor's shortcuts must not see the typing
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      void signIn();
    }
  }
</script>

<h3 class="section">Sync</h3>
{#if $syncAvailable === false}
  <p class="note">
    This copy of brainotes has no sync server, your notebooks stay in this browser. A copy deployed together with its PocketBase server syncs
    them across devices.
  </p>
{:else if $syncConfig.auth}
  <Field label="Signed in">
    <span class="value">{$syncConfig.auth.email}</span>
  </Field>
  <Field label="Status">
    <span class="value" class:bad={$syncStatus === 'error' || $syncStatus === 'offline'}>
      {STATUS[$syncStatus]}{#if $syncStatus === 'idle' && $lastSynced}, last at {since($lastSynced)}{/if}
    </span>
  </Field>
  {#if $syncMessage}
    <p class="help">{$syncMessage}</p>
  {/if}
  <div class="buttons">
    <button class="btn" onclick={syncNow} disabled={$syncStatus === 'syncing'}>Sync now</button>
    <button class="btn" onclick={signOut}>Sign out</button>
  </div>
  <p class="help">Signing out stops the sync. The notebooks stay in this browser.</p>
{:else}
  <Field label="Email">
    <input class="text" bind:value={email} type="email" autocomplete="username" spellcheck="false" aria-label="Email" {onkeydown} />
  </Field>
  <Field label="Password">
    <input class="text" bind:value={password} type="password" autocomplete="current-password" aria-label="Password" {onkeydown} />
  </Field>
  {#if problem || $syncMessage}
    <p class="help bad">{problem || $syncMessage}</p>
  {/if}
  <div class="buttons">
    <button class="btn primary" onclick={signIn} disabled={busy || !email.trim() || !password}>Sign in</button>
  </div>
  <p class="help">
    Signed in, your notebooks follow you to every device you sign in on. The first sync sends every notebook of this browser to the
    account. Accounts are made by whoever runs the server.
  </p>
{/if}

<style>
  .section {
    margin: 12px 8px 4px;
    font-family: var(--font-editor);
    font-size: 10px;
    font-weight: 500;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--text-muted);
    border-bottom: 1px solid var(--border);
    padding-bottom: 4px;
  }

  .section:first-child {
    margin-top: 0;
  }

  .help {
    padding: 0 8px 6px 124px;
    font-size: 11px;
    line-height: 1.5;
    color: var(--text-muted);
  }

  .note {
    padding: 2px 8px 6px;
    font-size: 11.5px;
    line-height: 1.5;
    color: var(--text-secondary);
  }

  .bad {
    color: var(--error);
  }

  .text {
    width: 100%;
    padding: 4px 8px;
    font-family: var(--font-ui);
    font-size: 12px;
    color: var(--text-primary);
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    outline: none;
  }

  .text:focus {
    border-color: var(--accent);
  }

  .value {
    font-size: 12px;
    color: var(--text-secondary);
  }

  .buttons {
    display: flex;
    gap: 8px;
    padding: 4px 8px 6px 124px;
  }

  .btn {
    padding: 5px 12px;
    font-size: 12px;
    font-weight: 500;
    color: var(--text-secondary);
    background: var(--bg-elevated);
    border: 1px solid var(--border);
  }

  .btn:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .btn:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .btn.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #111;
  }

  .btn.primary:hover:not(:disabled) {
    background: var(--accent-hover);
  }
</style>

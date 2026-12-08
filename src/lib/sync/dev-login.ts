// pnpm dev only: a tab that is not signed in signs in with one of the accounts
// compose.dev.yaml makes (PB_DEV_ACCOUNTS). the runner loads this module behind
// import.meta.env.DEV, so no build has it
//   ?as=bob    signs in as bob@brainotes.test
//   ?as=none   stays signed out, for trying the sign in or a new device
// a tab that is signed in already stays with its account: signing in as another one
// would send this browser's notebooks to that account

import { get } from 'svelte/store';
import { SYNC_SERVER, syncConfig } from '$lib/stores/sync';

const DEFAULT = 'alice';
const DOMAIN = 'brainotes.test';
// the dev password of compose.dev.yaml, the accounts exist nowhere else
const PASSWORD = 'brainotes-dev';

export async function devSignIn() {
  if (get(syncConfig).auth) return;
  const who = new URLSearchParams(location.search).get('as') || DEFAULT;
  if (who === 'none') return;
  const email = who.includes('@') ? who : `${who}@${DOMAIN}`;
  try {
    const { signIn } = await import('./pocketbase');
    const auth = await signIn(SYNC_SERVER, email, PASSWORD);
    // another tab may have signed in meanwhile
    if (get(syncConfig).auth) return;
    syncConfig.set({ auth });
    console.info(`[sync] dev: signed in as ${email}, ?as=NAME for another account, ?as=none to stay signed out`);
  } catch (err) {
    console.warn(`[sync] dev: could not sign in as ${email}. Is the dev server up (docker compose -f compose.dev.yaml up pocketbase)?`, err);
  }
}

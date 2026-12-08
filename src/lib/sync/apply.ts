// a record from the server goes into the browser's library. when this browser
// changed the same record and did not send that yet, the two are merged:
// - a page changed on both sides: the server's stays, this one's becomes a new page after it
// - a notebook changed on both sides: name, link and references from the newer one, the
//   page lists merged against the pages both had at the last sync
// - a delete on one side and a change on the other: here the change wins when it is
//   local, a local delete wins over a change from the server

import { newId } from '$lib/engine/doc';
import type { Notebook, PageMeta } from '$lib/engine/types';
import { database, syncKey, type Incoming, type OutboxEntry, type RemoteEntry } from '$lib/storage/db';

export interface Conflict {
  notebookId: string;
  // the page the server's version is on, and the new one with this browser's version
  page: string;
  copy: string;
}

export interface Applied {
  notebookId: string;
  notebook: boolean;
  pages: string[];
  removed: boolean;
  conflicts: Conflict[];
}

function nothing(notebookId: string): Applied {
  return { notebookId, notebook: false, pages: [], removed: false, conflicts: [] };
}

// three way: a page only on one side is new there when the last sync did not have it,
// and deleted on the other side when it did. shared pages take the newer side's meta
export function mergePages(local: PageMeta[], remote: PageMeta[], base: string[] | undefined, localNewer: boolean): PageMeta[] {
  const had = new Set(base ?? []);
  const localIds = new Set(local.map((p) => p.id));
  const remoteIds = new Set(remote.map((p) => p.id));
  const localById = new Map(local.map((p) => [p.id, p]));
  const out: PageMeta[] = [];
  for (const meta of remote) {
    if (localIds.has(meta.id)) out.push(localNewer ? localById.get(meta.id)! : meta);
    // deleted here since the last sync
    else if (!had.has(meta.id)) out.push(meta);
  }
  // pages new here go after the page before them here
  for (let i = 0; i < local.length; i++) {
    const meta = local[i];
    if (remoteIds.has(meta.id) || had.has(meta.id)) continue;
    let at = 0;
    for (let k = i - 1; k >= 0; k--) {
      const before = out.findIndex((p) => p.id === local[k].id);
      if (before >= 0) {
        at = before + 1;
        break;
      }
    }
    out.splice(at, 0, meta);
  }
  return out;
}

export function mergeNotebooks(local: Notebook, remote: Notebook, base: string[] | undefined): Notebook {
  const localNewer = local.updatedAt > remote.updatedAt;
  const newer = localNewer ? local : remote;
  const merged: Notebook = {
    ...newer,
    id: local.id,
    createdAt: Math.min(local.createdAt, remote.createdAt),
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
    pages: mergePages(local.pages, remote.pages, base, localNewer),
    refs: [...newer.refs]
  };
  if (!newer.tex) delete merged.tex;
  return merged;
}

const STORES = ['notebooks', 'pages', 'assets', 'outbox', 'remote', 'inbox'] as const;

// in one transaction, so a crash never leaves half a merge
export async function applyIncoming(incoming: Incoming): Promise<Applied> {
  const db = await database();
  const tx = db.transaction([...STORES], 'readwrite');
  const result = nothing(incoming.notebookId);
  const remoteStore = tx.objectStore('remote');
  const outbox = tx.objectStore('outbox');
  const known = await remoteStore.get(incoming.key);
  void tx.objectStore('inbox').delete(incoming.key);
  if (known && known.rev >= incoming.rev) {
    await tx.done;
    return result;
  }
  const local = await outbox.get(incoming.key);
  const seen: RemoteEntry = { key: incoming.key, pbId: incoming.pbId, rev: incoming.rev };

  const queue = (entry: Omit<OutboxEntry, 'key' | 'at'>) =>
    outbox.put({ ...entry, key: syncKey(entry.kind, entry.id), at: Date.now() });

  if (incoming.kind === 'notebook') {
    const notebooks = tx.objectStore('notebooks');
    const id = incoming.notebookId;
    if (incoming.deleted) {
      // a local change keeps the notebook, the next push brings it back
      const pending = (await outbox.getAll()).filter((e) => e.notebookId === id && e.op === 'put');
      if (pending.length === 0) {
        void notebooks.delete(id);
        for (const name of ['pages', 'assets'] as const) {
          const store = tx.objectStore(name);
          for (const key of await store.index('notebookId').getAllKeys(id)) void store.delete(key);
        }
        for (const e of await outbox.getAll()) if (e.notebookId === id) void outbox.delete(e.key);
        result.removed = true;
      }
    } else if (incoming.notebook) {
      const remote = incoming.notebook;
      seen.pages = remote.pages.map((p) => p.id);
      if (!local) {
        void notebooks.put(remote);
        result.notebook = true;
      } else if (local.op === 'put') {
        const mine = await notebooks.get(id);
        const merged = mine ? mergeNotebooks(mine, remote, known?.pages) : remote;
        void notebooks.put(merged);
        // the merge goes back up, so the server has it too
        void queue({ kind: 'notebook', id, notebookId: id, op: 'put' });
        result.notebook = true;
      }
      // deleted here: that wins, the tombstone goes up with the next push
    }
  } else if (incoming.kind === 'page') {
    const pages = tx.objectStore('pages');
    const id = incoming.key.slice('page:'.length);
    if (!local) {
      if (incoming.deleted) void pages.delete(id);
      else if (incoming.page) void pages.put(incoming.page);
      result.pages.push(id);
    } else if (local.op === 'put' && !incoming.deleted && incoming.page) {
      const mine = await pages.get(id);
      void pages.put(incoming.page);
      void outbox.delete(incoming.key);
      result.pages.push(id);
      const notebooks = tx.objectStore('notebooks');
      const notebook = mine ? await notebooks.get(incoming.notebookId) : undefined;
      const index = notebook?.pages.findIndex((p) => p.id === id) ?? -1;
      if (mine && notebook && index >= 0) {
        const copy = newId();
        const meta = notebook.pages[index];
        const copyMeta: PageMeta = { ...meta, id: copy, paper: { ...meta.paper } };
        if (meta.pdf) copyMeta.pdf = { ...meta.pdf };
        notebook.pages.splice(index + 1, 0, copyMeta);
        notebook.updatedAt = Date.now();
        void pages.put({ ...mine, id: copy });
        void notebooks.put(notebook);
        void queue({ kind: 'page', id: copy, notebookId: notebook.id, op: 'put' });
        void queue({ kind: 'notebook', id: notebook.id, notebookId: notebook.id, op: 'put' });
        result.pages.push(copy);
        result.notebook = true;
        result.conflicts.push({ notebookId: notebook.id, page: id, copy });
      }
    }
    // a local change against a delete stays and goes up again, a local delete wins
  } else {
    const assets = tx.objectStore('assets');
    const id = incoming.key.slice('asset:'.length);
    if (!local) {
      if (incoming.deleted) void assets.delete(id);
      else if (incoming.asset) void assets.put(incoming.asset);
    }
    // files never change, a local use against a delete keeps the file
  }

  void remoteStore.put(seen);
  await tx.done;
  return result;
}

// what the server sent for a notebook open in a tab, waiting there
export async function keepForLater(incoming: Incoming) {
  await (await database()).put('inbox', incoming);
}

export async function waiting(notebookId?: string): Promise<Incoming[]> {
  const db = await database();
  const list = notebookId ? await db.getAllFromIndex('inbox', 'notebookId', notebookId) : await db.getAll('inbox');
  // notebooks first, a page copy needs its notebook as the server has it
  const order = { notebook: 0, asset: 1, page: 2 };
  return list.sort((a, b) => order[a.kind] - order[b.kind]);
}

// the open notebook's tab, after its own save: everything waiting for it, merged
export async function takeInbox(notebookId: string): Promise<Applied> {
  const all = nothing(notebookId);
  for (const incoming of await waiting(notebookId)) {
    const one = await applyIncoming(incoming);
    all.notebook ||= one.notebook;
    all.removed ||= one.removed;
    all.pages.push(...one.pages);
    all.conflicts.push(...one.conflicts);
  }
  return all;
}

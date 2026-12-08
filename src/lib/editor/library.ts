import { get } from 'svelte/store';
import { plugActions } from './actions';
import { commitText, showNotebook, type Session } from './canvas';
import { Doc, newNotebook } from '$lib/engine/doc';
import { penIsDown } from '$lib/engine/input';
import type { Item, Notebook, NotebookKind } from '$lib/engine/types';
import {
  deleteNotebook,
  getNotebook,
  getPages,
  importNotebook,
  listNotebooks,
  markStarter,
  putNotebook,
  untouchedStarter,
  type AssetRecord
} from '$lib/storage/db';
import { PageLoader } from '$lib/storage/loader';
import { packItems, unpackItems } from '$lib/storage/pack';
import { takeInbox, type Conflict } from '$lib/sync/apply';
import { startSync, syncSaved } from '$lib/sync/runner';
import { reloadRefs } from './references';
import { dropRescue, keepRescue, recover } from '$lib/storage/rescue';
import { Saver } from '$lib/storage/saver';
import { lockNotebook, unlockNotebook } from './locks';
import {
  activeTool,
  addToast,
  library,
  notebookOpen,
  saveState,
  starting,
  type NotebookSummary
} from '$lib/stores/app';
import { preferences } from '$lib/stores/preferences';

// the notebook open last, empty once it was closed
const LAST_KEY = 'brainotes-last';

let session: Session | null = null;
// one step after the other, a double click must not open two notebooks
let queue: Promise<void> = Promise.resolve();

function run(work: () => Promise<void>): Promise<void> {
  queue = queue.then(work).catch((err) => {
    console.error(err);
    addToast('Something went wrong with the browser storage', 'error');
  });
  return queue;
}

function summary(notebook: Notebook): NotebookSummary {
  return {
    id: notebook.id,
    name: notebook.name,
    kind: notebook.kind,
    pageCount: notebook.pages.length,
    modifiedAt: notebook.updatedAt,
    tex: notebook.tex ?? ''
  };
}

function newestFirst(list: NotebookSummary[]): NotebookSummary[] {
  return list.sort((a, b) => b.modifiedAt - a.modifiedAt);
}

function remember(id: string) {
  try {
    localStorage.setItem(LAST_KEY, id);
  } catch {}
}

function lastOpened(): string | null {
  try {
    return localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}

async function refresh() {
  const all = await listNotebooks();
  library.set(newestFirst(all.map(summary)));
}

// the open notebook's row follows memory, it is added when stored some other way
function updateRow() {
  if (!session) return;
  const row = summary(session.doc.notebook);
  library.update((list) => newestFirst([row, ...list.filter((n) => n.id !== row.id)]));
}

export function uniqueName(base: string): string {
  const names = new Set(get(library).map((n) => n.name));
  if (!names.has(base)) return base;
  let i = 2;
  while (names.has(`${base} ${i}`)) i++;
  return `${base} ${i}`;
}

// ready means the pages are in memory already. the caller holds the lock
function start(notebook: Notebook, ready: boolean) {
  const doc = new Doc(notebook, ready ? {} : null);
  const loader = new PageLoader(doc, (index) => addToast(`Page ${index + 1} could not be read from the browser storage`, 'error', 8000));
  const saver = new Saver(doc, {
    state: (state) => {
      saveState.set(state);
      if (state === 'saved') dropRescue(notebook.id);
      // the dot alone is easy to miss, it keeps trying in the meantime
      if (state === 'failed') addToast('Could not save, the browser storage may be full. Trying again...', 'error', 8000);
    },
    saved: () => {
      updateRow();
      syncSaved();
    }
  });
  session = { doc, loader, saver };
  saveState.set('saved');
  updateRow();
  showNotebook(session);
  notebookOpen.set(true);
  remember(notebook.id);
}

async function stop() {
  const current = session;
  if (!current) return;
  commitText();
  session = null;
  current.loader.close();
  await current.saver.flush();
  // ink drawn while that write ran goes as well
  if (current.saver.pending) await current.saver.flush();
  current.saver.close();
  // a write that failed leaves its pages in local storage for the next open
  if (current.saver.pending) {
    const name = current.doc.notebook.name;
    if (keepRescue(current.saver.unsaved())) {
      addToast(`The last changes to "${name}" are kept until the browser storage works again`, 'warning', 8000);
    } else {
      addToast(`The last changes to "${name}" could not be stored`, 'error', 8000);
    }
  }
  unlockNotebook(current.doc.notebook.id);
}

function hide() {
  showNotebook(null);
  notebookOpen.set(false);
  saveState.set('saved');
  remember('');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// another device changed the open notebook. what this tab has goes to storage first,
// so the merge sees it, then the merged notebook takes the place of the one in memory
async function takeRemote(id: string) {
  const current = session;
  if (!current || current.doc.notebook.id !== id) return;
  while (penIsDown()) await sleep(100);
  await current.saver.flush();
  if (current.saver.pending) await current.saver.flush();
  const applied = await takeInbox(id);
  if (session !== current) return;
  if (applied.removed) {
    const name = current.doc.notebook.name;
    session = null;
    current.loader.close();
    current.saver.close();
    hide();
    unlockNotebook(id);
    addToast(`"${name}" was deleted on another device`, 'warning', 6000);
    await refresh();
    return;
  }
  tellConflicts(applied.conflicts);
  if (!applied.notebook && applied.pages.length === 0) return;
  const notebook = await getNotebook(id);
  if (!notebook || session !== current) return;
  const listed = new Set(notebook.pages.map((p) => p.id));
  const ids = [...new Set(applied.pages)].filter((p) => listed.has(p));
  const records = await getPages(ids);
  const items: Record<string, Item[]> = {};
  for (let i = 0; i < ids.length; i++) {
    const record = records[i];
    items[ids[i]] = record ? await unpackItems(record) : [];
  }
  if (session !== current) return;
  current.doc.takeRemote(notebook, items, current.saver.dirtyPages);
  reloadRefs();
  updateRow();
}

// a new device made its starter before the account's notebooks came in. while
// nothing was written in it, it goes and the newest of them opens in its place
async function dropStarter() {
  const id = await untouchedStarter();
  if (!id) return;
  const others = get(library).filter((n) => n.id !== id);
  if (others.length === 0) return;
  if (session?.doc.notebook.id === id) {
    const current = session;
    const notebook = current.doc.notebook;
    // ink or a new name that is not stored yet
    if (notebook.updatedAt !== notebook.createdAt || current.saver.pending) return;
    session = null;
    current.loader.close();
    current.saver.close();
    await current.saver.settled();
    try {
      await deleteNotebook(id);
    } finally {
      unlockNotebook(id);
    }
    await refresh();
    const next = get(library)[0];
    if (next && !(await openStored(next.id, true))) return;
    hide();
    return;
  }
  // open in another tab, that tab drops it itself
  if (!(await lockNotebook(id))) return;
  try {
    await deleteNotebook(id);
  } finally {
    unlockNotebook(id);
  }
  await refresh();
}

function tellConflicts(list: Conflict[]) {
  for (const conflict of list) {
    const open = session?.doc.notebook.id === conflict.notebookId ? session.doc : null;
    const where = open ? `Page ${open.indexOf(conflict.page) + 1}` : 'A page';
    const name = get(library).find((n) => n.id === conflict.notebookId)?.name ?? 'a notebook';
    addToast(`${where} of "${name}" was changed on another device too, your version is the page after it`, 'warning', 8000);
  }
}

// the name in quotes for a toast, another tab may have made the notebook
async function nameOf(id: string): Promise<string> {
  const name = get(library).find((n) => n.id === id)?.name ?? (await getNotebook(id).catch(() => undefined))?.name;
  return name ? `"${name}"` : 'That notebook';
}

// quiet leaves out the toast for a notebook that is gone. gives back why it
// did not open, empty when it did
async function openStored(id: string, quiet = false): Promise<string> {
  if (session?.doc.notebook.id === id) return '';
  if (!(await lockNotebook(id))) {
    const problem = `${await nameOf(id)} is open in another tab`;
    addToast(problem, 'warning', 5000);
    return problem;
  }
  // the stored copy is older than what the last tab kept, it waits for that
  if (!(await recover(id))) {
    unlockNotebook(id);
    const problem = `${await nameOf(id)} has changes the browser storage did not take yet, try again in a moment`;
    addToast(problem, 'error', 8000);
    return problem;
  }
  const notebook = await getNotebook(id);
  if (!notebook) {
    unlockNotebook(id);
    const problem = 'That notebook is not there any more';
    if (!quiet) addToast(problem, 'warning');
    await refresh();
    return problem;
  }
  await stop();
  start(notebook, false);
  return '';
}

// for code that waits until the notebook is open, it throws with the reason when it did not
export async function openNotebookById(id: string): Promise<void> {
  let problem = '';
  await run(async () => {
    problem = await openStored(id);
  });
  if (problem) throw new Error(problem);
  if (session?.doc.notebook.id !== id) throw new Error('The notebook could not be read from the browser storage');
}

// a page without items is not written, so a 500 page pdf goes in as one record and its file
async function store(notebook: Notebook, items: Record<string, Item[]> = {}, assets: AssetRecord[] = []) {
  const pages = [];
  for (const meta of notebook.pages) {
    const list = items[meta.id];
    if (list && list.length > 0) pages.push({ id: meta.id, notebookId: notebook.id, ...(await packItems(list)) });
  }
  await importNotebook(notebook, pages, assets);
  syncSaved();
}

// stored first, so a failed write leaves the open notebook as it was
async function create(kind: NotebookKind, name: string): Promise<Notebook> {
  const notebook = newNotebook(kind, name, get(preferences).paper);
  await store(notebook);
  library.update((list) => [summary(notebook), ...list]);
  return notebook;
}

// stored, opened and waited for. the name gets a number when it is taken already
export async function createNotebook(kind: NotebookKind, name: string): Promise<string> {
  let id = '';
  await run(async () => {
    const notebook = await create(kind, uniqueName(name));
    await lockNotebook(notebook.id);
    await stop();
    start(notebook, true);
    id = notebook.id;
  });
  if (!id) throw new Error('The new notebook could not be stored in the browser');
  return id;
}

// a notebook made somewhere else, from a pdf or a file
export function addNotebook(notebook: Notebook, items: Record<string, Item[]> = {}, assets: AssetRecord[] = []) {
  return run(async () => {
    await store(notebook, items, assets);
    await lockNotebook(notebook.id);
    await stop();
    start(notebook, false);
  });
}

// the very first launch gets a notebook to write in right away. first is
// opened instead of the last one, a link with ?notebook= asks for that
export function startLibrary(first: string | null = null): () => void {
  void navigator.storage?.persist?.().catch(() => {});

  // a tab on its way out may not finish the write, local storage gets it too
  const flush = () => {
    if (session) commitText();
    keepRescue(session?.saver.unsaved() ?? null);
    void session?.saver.flush();
  };
  // coming back to the tab shows what other tabs made in the meantime
  const onvisibility = () => {
    if (document.visibilityState === 'hidden') flush();
    else void run(refresh);
  };
  document.addEventListener('visibilitychange', onvisibility);
  window.addEventListener('pagehide', flush);

  const stopSync = startSync({
    libraryChanged: () =>
      void run(async () => {
        await refresh();
        await dropStarter();
      }),
    arrived: (id) => {
      if (session?.doc.notebook.id === id) void run(() => takeRemote(id));
    },
    conflicts: tellConflicts,
    openHere: () => session?.doc.notebook.id ?? ''
  });

  void run(async () => {
    try {
      const all = newestFirst((await listNotebooks()).map(summary));
      library.set(all);
      const last = lastOpened();
      if (first) {
        await openStored(first);
      } else if (all.length === 0 && last === null) {
        const notebook = await create('paper', 'My notes');
        await markStarter(notebook.id);
        await lockNotebook(notebook.id);
        start(notebook, true);
        activeTool.set('pen');
      } else {
        // no note of the last one means its record got lost, the newest will do
        const id = last ?? all[0]?.id;
        if (id) await openStored(id, true);
      }
    } catch (err) {
      // no storage at all (a locked down browser): notes work but do not stay
      console.error(err);
      addToast('This browser does not let brainotes keep your notes', 'warning', 6000);
      start(newNotebook('paper', 'My notes', get(preferences).paper), true);
    } finally {
      starting.set(false);
    }
  });

  return () => {
    stopSync();
    document.removeEventListener('visibilitychange', onvisibility);
    window.removeEventListener('pagehide', flush);
  };
}

plugActions({
  newNotebook: (kind) => {
    // a storage error has had its toast already
    void createNotebook(kind, kind === 'board' ? 'Whiteboard' : 'Notebook').catch(() => {});
  },
  openNotebook: (id) => {
    void run(async () => {
      await openStored(id);
    });
  },
  closeNotebook: () => {
    void run(async () => {
      await stop();
      hide();
    });
  },
  renameNotebook: (name, id) => {
    if (!id || id === session?.doc.notebook.id) {
      // the saver writes it with the next save
      session?.doc.rename(name);
      updateRow();
      return;
    }
    void run(async () => {
      // a tab with it open would write the old name back, so the lock is held meanwhile
      if (!(await lockNotebook(id))) {
        addToast(`${await nameOf(id)} is open in another tab, rename it there`, 'warning', 5000);
        return;
      }
      try {
        const notebook = await getNotebook(id);
        if (!notebook) return;
        notebook.name = name;
        // the newer name wins when another device renamed it too
        notebook.updatedAt = Date.now();
        await putNotebook(notebook);
        syncSaved();
      } finally {
        unlockNotebook(id);
      }
      await refresh();
    });
  },
  deleteNotebook: (id) => {
    void run(async () => {
      if (session?.doc.notebook.id === id) {
        const current = session;
        session = null;
        current.loader.close();
        current.saver.close();
        // a write that was already on its way finishes before the delete
        await current.saver.settled();
        hide();
      } else if (!(await lockNotebook(id))) {
        addToast(`${await nameOf(id)} is open in another tab, close it there first`, 'warning', 5000);
        return;
      }
      try {
        await deleteNotebook(id);
        syncSaved();
      } finally {
        unlockNotebook(id);
      }
      dropRescue(id);
      await refresh();
    });
  }
});

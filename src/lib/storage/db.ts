import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction, type StoreNames } from 'idb';
import type { Notebook } from '$lib/engine/types';
import type { PackedItems } from './pack';

export interface PageRecord extends PackedItems {
  id: string;
  notebookId: string;
}

export type AssetKind = 'pdf' | 'image';

export interface AssetRecord {
  id: string;
  notebookId: string;
  kind: AssetKind;
  name: string;
  type: string;
  blob: Blob;
  w?: number;
  h?: number;
  pageCount?: number;
}

// what the sync has to send: one entry per record, the newest change wins
export type SyncKind = 'notebook' | 'page' | 'asset';

export interface OutboxEntry {
  key: string;
  kind: SyncKind;
  id: string;
  notebookId: string;
  op: 'put' | 'delete';
  at: number;
}

// the version of a record on the server the last time this browser saw it. for a
// notebook also its pages then, so a page missing on one side is known to be new on
// the other or deleted there
export interface RemoteEntry {
  key: string;
  pbId: string;
  rev: number;
  pages?: string[];
}

// a record as the server has it, files downloaded already. a notebook that is open
// in a tab gets these in the inbox, that tab takes them in between two of its saves
export type Incoming =
  | { kind: 'notebook'; key: string; pbId: string; rev: number; deleted: boolean; notebookId: string; notebook?: Notebook }
  | { kind: 'page'; key: string; pbId: string; rev: number; deleted: boolean; notebookId: string; page?: PageRecord }
  | { kind: 'asset'; key: string; pbId: string; rev: number; deleted: boolean; notebookId: string; asset?: AssetRecord };

interface Schema extends DBSchema {
  notebooks: { key: string; value: Notebook };
  pages: { key: string; value: PageRecord; indexes: { notebookId: string } };
  assets: { key: string; value: AssetRecord; indexes: { notebookId: string } };
  outbox: { key: string; value: OutboxEntry };
  remote: { key: string; value: RemoteEntry };
  inbox: { key: string; value: Incoming; indexes: { notebookId: string } };
  // pull cursors and the account the sync state belongs to
  meta: { key: string; value: unknown };
}

export type Database = IDBPDatabase<Schema>;
type StoreName = StoreNames<Schema>;

const NAME = 'brainotes';
const VERSION = 2;

export function syncKey(kind: SyncKind, id: string): string {
  return `${kind}:${id}`;
}

function entry(kind: SyncKind, id: string, notebookId: string, op: 'put' | 'delete'): OutboxEntry {
  return { key: syncKey(kind, id), kind, id, notebookId, op, at: Date.now() };
}

let opening: Promise<Database> | null = null;

export function database(): Promise<Database> {
  if (!opening) {
    opening = openDB<Schema>(NAME, VERSION, {
      async upgrade(db, oldVersion, _newVersion, tx) {
        if (oldVersion < 1) {
          db.createObjectStore('notebooks', { keyPath: 'id' });
          db.createObjectStore('pages', { keyPath: 'id' }).createIndex('notebookId', 'notebookId');
          db.createObjectStore('assets', { keyPath: 'id' }).createIndex('notebookId', 'notebookId');
        }
        if (oldVersion < 2) {
          db.createObjectStore('outbox', { keyPath: 'key' });
          db.createObjectStore('remote', { keyPath: 'key' });
          db.createObjectStore('meta');
          db.createObjectStore('inbox', { keyPath: 'key' }).createIndex('notebookId', 'notebookId');
          // what was there before the sync existed goes out with the first one
          if (oldVersion >= 1) await queueAll(tx);
        }
      },
      // a newer version of the app opened in another tab, this one lets it upgrade
      blocking() {
        void opening?.then((db) => db.close());
        opening = null;
      },
      terminated() {
        opening = null;
      }
    });
  }
  return opening;
}

// for tests that switch between two browsers
export async function closeDatabase() {
  const current = opening;
  opening = null;
  if (current) (await current).close();
}

export async function listNotebooks(): Promise<Notebook[]> {
  return (await database()).getAll('notebooks');
}

export async function getNotebook(id: string): Promise<Notebook | undefined> {
  return (await database()).get('notebooks', id);
}

// every record of the library into the outbox, for a first sync with an account
async function queueAll(tx: IDBPTransaction<Schema, StoreName[], 'versionchange' | 'readwrite'>) {
  const outbox = tx.objectStore('outbox');
  for (const id of await tx.objectStore('notebooks').getAllKeys()) {
    void outbox.put(entry('notebook', id, id, 'put'));
  }
  for (const name of ['pages', 'assets'] as const) {
    let cursor = await tx.objectStore(name).openCursor();
    while (cursor) {
      void outbox.put(entry(name === 'pages' ? 'page' : 'asset', cursor.value.id, cursor.value.notebookId, 'put'));
      cursor = await cursor.continue();
    }
  }
}

export async function putNotebook(notebook: Notebook) {
  const db = await database();
  const tx = db.transaction(['notebooks', 'outbox'], 'readwrite');
  void tx.objectStore('notebooks').put(notebook);
  void tx.objectStore('outbox').put(entry('notebook', notebook.id, notebook.id, 'put'));
  await tx.done;
}

// one transaction, so the page list and the pages never disagree
export interface Changes {
  notebook?: Notebook;
  pages: PageRecord[];
  deleted: string[];
}

export async function writeChanges(changes: Changes) {
  const db = await database();
  const tx = db.transaction(['notebooks', 'pages', 'outbox'], 'readwrite');
  const pages = tx.objectStore('pages');
  const outbox = tx.objectStore('outbox');
  for (const page of changes.pages) {
    void pages.put(page);
    void outbox.put(entry('page', page.id, page.notebookId, 'put'));
  }
  for (const id of changes.deleted) {
    void pages.delete(id);
    void outbox.put(entry('page', id, changes.notebook?.id ?? '', 'delete'));
  }
  if (changes.notebook) {
    void tx.objectStore('notebooks').put(changes.notebook);
    void outbox.put(entry('notebook', changes.notebook.id, changes.notebook.id, 'put'));
  }
  await tx.done;
}

export async function importNotebook(notebook: Notebook, pages: PageRecord[], assets: AssetRecord[] = []) {
  const db = await database();
  const tx = db.transaction(['notebooks', 'pages', 'assets', 'outbox'], 'readwrite');
  const outbox = tx.objectStore('outbox');
  for (const page of pages) {
    void tx.objectStore('pages').put(page);
    void outbox.put(entry('page', page.id, notebook.id, 'put'));
  }
  for (const asset of assets) {
    void tx.objectStore('assets').put(asset);
    void outbox.put(entry('asset', asset.id, notebook.id, 'put'));
  }
  void tx.objectStore('notebooks').put(notebook);
  void outbox.put(entry('notebook', notebook.id, notebook.id, 'put'));
  await tx.done;
}

export async function deleteNotebook(id: string) {
  const db = await database();
  const tx = db.transaction(['notebooks', 'pages', 'assets', 'outbox'], 'readwrite');
  const outbox = tx.objectStore('outbox');
  void tx.objectStore('notebooks').delete(id);
  void outbox.put(entry('notebook', id, id, 'delete'));
  for (const name of ['pages', 'assets'] as const) {
    const store = tx.objectStore(name);
    const keys = await store.index('notebookId').getAllKeys(id);
    for (const key of keys) {
      void store.delete(key);
      void outbox.put(entry(name === 'pages' ? 'page' : 'asset', key, id, 'delete'));
    }
  }
  await tx.done;
}

export async function getPage(id: string): Promise<PageRecord | undefined> {
  return (await database()).get('pages', id);
}

export async function getPages(ids: string[]): Promise<(PageRecord | undefined)[]> {
  const db = await database();
  const tx = db.transaction('pages');
  const records = await Promise.all(ids.map((id) => tx.store.get(id)));
  await tx.done;
  return records;
}

export async function listPages(notebookId: string): Promise<PageRecord[]> {
  return (await database()).getAllFromIndex('pages', 'notebookId', notebookId);
}

export async function getAsset(id: string): Promise<AssetRecord | undefined> {
  return (await database()).get('assets', id);
}

export async function putAsset(asset: AssetRecord) {
  const db = await database();
  const tx = db.transaction(['assets', 'outbox'], 'readwrite');
  void tx.objectStore('assets').put(asset);
  void tx.objectStore('outbox').put(entry('asset', asset.id, asset.notebookId, 'put'));
  await tx.done;
}

export async function deleteAsset(id: string) {
  const db = await database();
  const tx = db.transaction(['assets', 'outbox'], 'readwrite');
  const asset = await tx.objectStore('assets').get(id);
  void tx.objectStore('assets').delete(id);
  void tx.objectStore('outbox').put(entry('asset', id, asset?.notebookId ?? '', 'delete'));
  await tx.done;
}

// a fresh account gets the whole library of this browser, the old sync state goes
// an untouched starter stays here, the account may have notebooks already
export async function resetSync(userId: string) {
  const db = await database();
  const tx = db.transaction(['notebooks', 'pages', 'assets', 'outbox', 'remote', 'meta', 'inbox'], 'readwrite');
  const starter = await tx.objectStore('meta').get('starter');
  await tx.objectStore('remote').clear();
  await tx.objectStore('meta').clear();
  await tx.objectStore('inbox').clear();
  await queueAll(tx);
  void tx.objectStore('meta').put(userId, 'userId');
  if (typeof starter === 'string') {
    void tx.objectStore('meta').put(starter, 'starter');
    if (await untouched(tx, starter)) void tx.objectStore('outbox').delete(syncKey('notebook', starter));
  }
  await tx.done;
}

// the notebook the very first launch made, so there is something to write in
export async function markStarter(id: string) {
  await (await database()).put('meta', id, 'starter');
}

// nothing written, renamed or added since it was made
async function untouched(tx: IDBPTransaction<Schema, StoreName[], 'readonly' | 'readwrite' | 'versionchange'>, id: string): Promise<boolean> {
  const notebook = await tx.objectStore('notebooks').get(id);
  if (!notebook || notebook.updatedAt !== notebook.createdAt || notebook.pages.length !== 1) return false;
  const pages = await tx.objectStore('pages').index('notebookId').count(id);
  const assets = await tx.objectStore('assets').index('notebookId').count(id);
  return pages === 0 && assets === 0;
}

// the starter's id while it is still untouched
export async function untouchedStarter(): Promise<string | null> {
  const db = await database();
  const tx = db.transaction(['notebooks', 'pages', 'assets', 'meta']);
  const id = await tx.objectStore('meta').get('starter');
  const result = typeof id === 'string' && (await untouched(tx, id)) ? id : null;
  await tx.done;
  return result;
}

export async function listAssets(notebookId: string): Promise<AssetRecord[]> {
  return (await database()).getAllFromIndex('assets', 'notebookId', notebookId);
}

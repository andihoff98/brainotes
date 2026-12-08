import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it } from 'vitest';
import { newNotebook, newPageMeta, type PaperSetup } from '$lib/engine/doc';
import type { Item, Stroke } from '$lib/engine/types';
import {
  closeDatabase,
  database,
  deleteNotebook,
  getAsset,
  getNotebook,
  getPage,
  importNotebook,
  listNotebooks,
  markStarter,
  putNotebook,
  resetSync,
  untouchedStarter,
  writeChanges,
  type AssetRecord
} from '$lib/storage/db';
import { packItems, unpackItems } from '$lib/storage/pack';
import { mergePages, takeInbox } from './apply';
import { Engine } from './engine';
import { RemoteError, type Body, type Collection, type Page, type Remote, type RemoteRecord } from './remote';

const SETUP: PaperSetup = { style: 'lines', spacing: 24, color: 'white', size: 'a4' };

// a pocketbase in memory: owner only, rev checked like pb_hooks/rev.pb.js
class FakeServer {
  records = new Map<Collection, Map<string, RemoteRecord>>();
  files = new Map<string, Blob>();
  private clock = 0;
  private ids = 0;
  down = false;

  table(collection: Collection): Map<string, RemoteRecord> {
    let table = this.records.get(collection);
    if (!table) this.records.set(collection, (table = new Map()));
    return table;
  }

  stamp(): string {
    this.clock++;
    return `2026-12-08 10:00:${String(this.clock).padStart(6, '0')}Z`;
  }

  // blobs become file names, like pocketbase does
  fields(record: RemoteRecord, body: Body) {
    for (const [key, value] of Object.entries(body)) {
      if (value instanceof Blob) {
        const name = `${key}_${this.ids++}`;
        this.files.set(`${record.id}/${name}`, value);
        record[key] = name;
      } else if (value === null) {
        record[key] = '';
      } else {
        record[key] = value;
      }
    }
  }

  as(userId: string): Remote {
    const server = this;
    const check = () => {
      if (server.down) throw new RemoteError(0, 'down');
    };
    return {
      userId,
      async list(collection, since, page): Promise<Page> {
        check();
        const all = [...server.table(collection).values()]
          .filter((r) => r.owner === userId && (!since || r.updated >= since))
          .sort((a, b) => (a.updated < b.updated ? -1 : a.updated > b.updated ? 1 : 0));
        const items = all.slice((page - 1) * 2, page * 2).map((r) => ({ ...r }));
        return { items, more: page * 2 < all.length };
      },
      async get(collection, pbId) {
        check();
        const r = server.table(collection).get(pbId);
        if (!r || r.owner !== userId) throw new RemoteError(404, 'missing');
        return { ...r };
      },
      async findByLocalId(collection, localId) {
        check();
        const r = [...server.table(collection).values()].find((x) => x.owner === userId && x.localId === localId);
        return r ? { ...r } : null;
      },
      async create(collection, body) {
        check();
        const table = server.table(collection);
        if ([...table.values()].some((x) => x.owner === userId && x.localId === body.localId)) throw new RemoteError(400, 'unique');
        const record: RemoteRecord = { id: `pb${server.ids++}`, collectionId: collection, localId: '', rev: 1, deleted: false, updated: '', owner: userId };
        server.fields(record, body);
        record.rev = 1;
        record.updated = server.stamp();
        table.set(record.id, record);
        return { ...record };
      },
      async update(collection, pbId, body) {
        check();
        const record = server.table(collection).get(pbId);
        if (!record || record.owner !== userId) throw new RemoteError(404, 'missing');
        if (body.rev !== record.rev + 1) throw new RemoteError(409, 'changed');
        server.fields(record, body);
        record.updated = server.stamp();
        return { ...record };
      },
      async file(record, field) {
        check();
        return server.files.get(`${record.id}/${record[field]}`) ?? new Blob([]);
      }
    };
  }
}

// two browsers, each with its own storage
const browsers = new Map<string, IDBFactory>();
async function on(name: string) {
  await closeDatabase();
  if (!browsers.has(name)) browsers.set(name, new IDBFactory());
  globalThis.indexedDB = browsers.get(name)!;
}

let n = 0;
function stroke(x: number): Stroke {
  return { id: `s${n++}`, type: 'stroke', pen: 'ballpoint', color: '#000', size: 2, pts: new Float32Array([x, 0, 0.5, x + 10, 5, 0.5]) };
}

async function pageRecord(id: string, notebookId: string, items: Item[]) {
  return { id, notebookId, ...(await packItems(items)) };
}

async function itemsOf(id: string): Promise<Item[] | undefined> {
  const page = await getPage(id);
  return page ? unpackItems(page) : undefined;
}

async function outboxSize(): Promise<number> {
  return (await database()).count('outbox');
}

let server: FakeServer;

beforeEach(async () => {
  server = new FakeServer();
  browsers.clear();
  await on('a');
});

describe('outbox', () => {
  it('marks every write for the sync in the same step', async () => {
    const nb = newNotebook('paper', 'One', SETUP);
    await importNotebook(nb, [await pageRecord(nb.pages[0].id, nb.id, [stroke(0)])]);
    const db = await database();
    expect((await db.getAll('outbox')).map((e) => e.key).sort()).toEqual([`notebook:${nb.id}`, `page:${nb.pages[0].id}`].sort());
    await deleteNotebook(nb.id);
    const after = await db.getAll('outbox');
    expect(after.every((e) => e.op === 'delete')).toBe(true);
    expect(after).toHaveLength(2);
  });

  it('leaves an untouched starter notebook out of the first sync of an account', async () => {
    const starter = newNotebook('paper', 'My notes', SETUP);
    await importNotebook(starter, []);
    await markStarter(starter.id);
    const kept = newNotebook('paper', 'Written in', SETUP);
    await importNotebook(kept, [await pageRecord(kept.pages[0].id, kept.id, [stroke(0)])]);
    await resetSync('u1');
    expect(await untouchedStarter()).toBe(starter.id);
    const keys = (await (await database()).getAll('outbox')).map((e) => e.key);
    expect(keys).not.toContain(`notebook:${starter.id}`);
    expect(keys).toContain(`notebook:${kept.id}`);

    // written in, it is a notebook like any other
    await writeChanges({ notebook: { ...starter, updatedAt: starter.createdAt + 1 }, pages: [await pageRecord(starter.pages[0].id, starter.id, [stroke(1)])], deleted: [] });
    expect(await untouchedStarter()).toBeNull();
    await resetSync('u2');
    expect((await (await database()).getAll('outbox')).map((e) => e.key)).toContain(`notebook:${starter.id}`);
  });

  it('puts a library from before the sync in the outbox when the storage is upgraded', async () => {
    await closeDatabase();
    globalThis.indexedDB = new IDBFactory();
    const old = await openDB('brainotes', 1, {
      upgrade(db) {
        db.createObjectStore('notebooks', { keyPath: 'id' });
        db.createObjectStore('pages', { keyPath: 'id' }).createIndex('notebookId', 'notebookId');
        db.createObjectStore('assets', { keyPath: 'id' }).createIndex('notebookId', 'notebookId');
      }
    });
    const nb = newNotebook('paper', 'Old', SETUP);
    await old.put('notebooks', nb);
    await old.put('pages', await pageRecord(nb.pages[0].id, nb.id, [stroke(1)]));
    old.close();
    expect((await listNotebooks()).map((x) => x.name)).toEqual(['Old']);
    expect(await outboxSize()).toBe(2);
  });
});

describe('sync', () => {
  it('sends a notebook with its ink and files and another browser gets it', async () => {
    const nb = newNotebook('paper', 'Physics', SETUP);
    nb.pages.push(newPageMeta('paper', SETUP));
    const asset: AssetRecord = { id: 'pdf1', notebookId: nb.id, kind: 'pdf', name: 'a.pdf', type: 'application/pdf', blob: new Blob(['%PDF']), pageCount: 3 };
    await importNotebook(nb, [await pageRecord(nb.pages[0].id, nb.id, [stroke(0), stroke(20)])], [asset]);

    const a = await new Engine(server.as('u1')).round();
    expect(a.pushed).toBe(3);
    expect(await outboxSize()).toBe(0);

    await on('b');
    const b = await new Engine(server.as('u1')).round();
    expect(b.pulled).toBe(3);
    const got = await getNotebook(nb.id);
    expect(got?.name).toBe('Physics');
    expect(got?.pages.map((p) => p.id)).toEqual(nb.pages.map((p) => p.id));
    expect(await itemsOf(nb.pages[0].id)).toHaveLength(2);
    expect(await (await getAsset('pdf1'))?.blob.text()).toBe('%PDF');
    // what came in does not go back up
    expect(await outboxSize()).toBe(0);

    // another account sees none of it
    await on('c');
    expect((await new Engine(server.as('u2')).round()).pulled).toBe(0);
  });

  it('keeps both versions of a page written on two browsers', async () => {
    const nb = newNotebook('paper', 'Shared', SETUP);
    const page = nb.pages[0].id;
    await importNotebook(nb, [await pageRecord(page, nb.id, [stroke(0)])]);
    await new Engine(server.as('u1')).round();
    await on('b');
    await new Engine(server.as('u1')).round();

    // b writes and syncs first
    await writeChanges({ pages: [await pageRecord(page, nb.id, [stroke(0), stroke(1)])], deleted: [] });
    await new Engine(server.as('u1')).round();

    // a wrote on the same page meanwhile
    await on('a');
    await writeChanges({ pages: [await pageRecord(page, nb.id, [stroke(0), stroke(2), stroke(3)])], deleted: [] });
    const report = await new Engine(server.as('u1')).round();
    expect(report.conflicts).toHaveLength(1);
    const { copy } = report.conflicts[0];
    const local = await getNotebook(nb.id);
    expect(local?.pages.map((p) => p.id)).toEqual([page, copy]);
    expect(await itemsOf(page)).toHaveLength(2);
    expect(await itemsOf(copy)).toHaveLength(3);

    // b gets the copy too
    await on('b');
    await new Engine(server.as('u1')).round();
    expect((await getNotebook(nb.id))?.pages.map((p) => p.id)).toEqual([page, copy]);
    expect(await itemsOf(copy)).toHaveLength(3);
  });

  it('merges the page lists and takes the newer name', async () => {
    const nb = newNotebook('paper', 'List', SETUP);
    nb.pages.push(newPageMeta('paper', SETUP));
    const [p1, p2] = nb.pages.map((p) => p.id);
    await importNotebook(nb, []);
    await new Engine(server.as('u1')).round();
    await on('b');
    await new Engine(server.as('u1')).round();

    // b adds a page at the end and renames
    const fromB = (await getNotebook(nb.id))!;
    const added = newPageMeta('paper', SETUP);
    fromB.pages.push(added);
    fromB.name = 'Renamed on b';
    fromB.updatedAt = Date.now() + 1000;
    await putNotebook(fromB);
    await new Engine(server.as('u1')).round();

    // a deleted the first page and put a new one after the second
    await on('a');
    const fromA = (await getNotebook(nb.id))!;
    const mine = newPageMeta('paper', SETUP);
    fromA.pages = [fromA.pages[1], mine];
    fromA.updatedAt = Date.now();
    await putNotebook(fromA);
    await new Engine(server.as('u1')).round();

    const merged = (await getNotebook(nb.id))!;
    expect(merged.name).toBe('Renamed on b');
    expect(merged.pages.map((p) => p.id)).toEqual([p2, mine.id, added.id]);
    expect(merged.pages.some((p) => p.id === p1)).toBe(false);

    await on('b');
    await new Engine(server.as('u1')).round();
    expect((await getNotebook(nb.id))!.pages.map((p) => p.id)).toEqual([p2, mine.id, added.id]);
  });

  it('removes a deleted notebook on the other browser', async () => {
    const nb = newNotebook('paper', 'Gone', SETUP);
    await importNotebook(nb, [await pageRecord(nb.pages[0].id, nb.id, [stroke(0)])]);
    await new Engine(server.as('u1')).round();
    await on('b');
    await new Engine(server.as('u1')).round();
    expect(await getNotebook(nb.id)).toBeDefined();

    await on('a');
    await deleteNotebook(nb.id);
    await new Engine(server.as('u1')).round();
    await on('b');
    const report = await new Engine(server.as('u1')).round();
    expect(report.notebooks.has(nb.id)).toBe(true);
    expect(await getNotebook(nb.id)).toBeUndefined();
    expect(await getPage(nb.pages[0].id)).toBeUndefined();
  });

  it('leaves an open notebook to its tab until that tab takes it in', async () => {
    const nb = newNotebook('paper', 'Open', SETUP);
    const page = nb.pages[0].id;
    await importNotebook(nb, [await pageRecord(page, nb.id, [stroke(0)])]);
    await new Engine(server.as('u1')).round();
    await on('b');
    await new Engine(server.as('u1')).round();
    await on('a');
    await writeChanges({ pages: [await pageRecord(page, nb.id, [stroke(0), stroke(1)])], deleted: [] });
    await new Engine(server.as('u1')).round();

    await on('b');
    const arrived: string[] = [];
    await new Engine(server.as('u1'), { isOpen: async (id) => id === nb.id, arrived: (id) => arrived.push(id) }).round();
    expect(arrived).toContain(nb.id);
    expect(await itemsOf(page)).toHaveLength(1);
    const taken = await takeInbox(nb.id);
    expect(taken.pages).toEqual([page]);
    expect(await itemsOf(page)).toHaveLength(2);
  });

  it('keeps what is waiting when the server can not be reached', async () => {
    const nb = newNotebook('paper', 'Offline', SETUP);
    await importNotebook(nb, []);
    server.down = true;
    await expect(new Engine(server.as('u1')).round()).rejects.toBeInstanceOf(RemoteError);
    expect(await outboxSize()).toBe(1);
    server.down = false;
    await new Engine(server.as('u1')).round();
    expect(await outboxSize()).toBe(0);
  });
});

describe('mergePages', () => {
  const meta = (id: string) => ({ id, w: 1, h: 1, paper: { style: 'blank' as const, spacing: 10, color: 'white' as const } });
  const ids = (list: { id: string }[]) => list.map((p) => p.id);

  it('keeps new pages of both sides and drops pages deleted on either', () => {
    const base = ['a', 'b', 'c'];
    const local = ['a', 'x', 'c'].map(meta);
    const remote = ['a', 'b', 'y'].map(meta);
    expect(ids(mergePages(local, remote, base, false))).toEqual(['a', 'x', 'y']);
  });

  it('puts a new local page first when nothing before it is left', () => {
    expect(ids(mergePages(['x', 'a'].map(meta), ['a'].map(meta), ['a'], true))).toEqual(['x', 'a']);
  });
});


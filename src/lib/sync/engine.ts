// one round of sync: what changed here goes up, then what changed elsewhere comes down.
// the library in the browser stays the working copy, the server is where devices meet

import type { Notebook } from '$lib/engine/types';
import { database, syncKey, type AssetRecord, type Incoming, type OutboxEntry, type PageRecord, type SyncKind } from '$lib/storage/db';
import { applyIncoming, keepForLater, waiting, type Applied, type Conflict } from './apply';
import { RemoteError, type Body, type Collection, type Remote, type RemoteRecord } from './remote';

export interface EngineHooks {
  // a notebook open in some tab takes what came for it in that tab
  isOpen?: (notebookId: string) => Promise<boolean>;
  // something came for a notebook open in a tab, it is in the inbox
  arrived?: (notebookId: string) => void;
}

export interface Report {
  pushed: number;
  pulled: number;
  conflicts: Conflict[];
  // notebooks whose record or pages changed here
  notebooks: Set<string>;
}

const COLLECTION: Record<SyncKind, Collection> = { notebook: 'notebooks', page: 'pages', asset: 'assets' };
const KIND: Record<Collection, SyncKind> = { notebooks: 'notebook', pages: 'page', assets: 'asset' };
// a page refers to its notebook and its files, so those go first
const ORDER: Record<SyncKind, number> = { notebook: 0, asset: 1, page: 2 };
const PULL_ORDER: Collection[] = ['notebooks', 'assets', 'pages'];
// a record that keeps failing does not hold up the round forever
const PASSES = 3;

// an error the next round may not have: the server is away or busy
export function isTransient(err: unknown): boolean {
  return err instanceof RemoteError && (err.status === 0 || err.status === 429 || err.status >= 500);
}

export function isSignedOut(err: unknown): boolean {
  return err instanceof RemoteError && (err.status === 401 || err.status === 403);
}

function notebookBody(notebook: Notebook): Body {
  return {
    name: notebook.name,
    kind: notebook.kind,
    meta: { pages: notebook.pages, refs: notebook.refs, tex: notebook.tex ?? '', createdAt: notebook.createdAt },
    updatedAt: notebook.updatedAt
  };
}

function pageBody(page: PageRecord): Body {
  return { notebookId: page.notebookId, items: page.items, pts: page.pts, updatedAt: Date.now() };
}

function assetBody(asset: AssetRecord): Body {
  return {
    notebookId: asset.notebookId,
    kind: asset.kind,
    name: asset.name,
    type: asset.type,
    file: asset.blob,
    w: asset.w ?? 0,
    h: asset.h ?? 0,
    pageCount: asset.pageCount ?? 0
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

// a server record as the library's own, with its files
export async function incomingOf(remote: Remote, collection: Collection, record: RemoteRecord): Promise<Incoming> {
  const kind = KIND[collection];
  const base = { key: syncKey(kind, record.localId), pbId: record.id, rev: record.rev, deleted: record.deleted };
  if (kind === 'notebook') {
    const meta = (record.meta ?? {}) as { pages?: Notebook['pages']; refs?: string[]; tex?: string; createdAt?: number };
    if (record.deleted) return { ...base, kind, notebookId: record.localId };
    const notebook: Notebook = {
      id: record.localId,
      name: text(record.name),
      kind: record.kind === 'board' ? 'board' : 'paper',
      createdAt: count(meta.createdAt),
      updatedAt: count(record.updatedAt),
      pages: Array.isArray(meta.pages) ? meta.pages : [],
      refs: Array.isArray(meta.refs) ? meta.refs : []
    };
    if (meta.tex) notebook.tex = meta.tex;
    return { ...base, kind, notebookId: record.localId, notebook };
  }
  const notebookId = text(record.notebookId);
  if (kind === 'page') {
    if (record.deleted) return { ...base, kind, notebookId };
    const [items, pts] = await Promise.all([remote.file(record, 'items'), remote.file(record, 'pts')]);
    return { ...base, kind, notebookId, page: { id: record.localId, notebookId, items, pts } };
  }
  if (record.deleted) return { ...base, kind, notebookId };
  const blob = await remote.file(record, 'file');
  const asset: AssetRecord = {
    id: record.localId,
    notebookId,
    kind: record.kind === 'image' ? 'image' : 'pdf',
    name: text(record.name),
    type: text(record.type) || blob.type,
    blob: new Blob([blob], { type: text(record.type) || blob.type })
  };
  if (count(record.w)) asset.w = count(record.w);
  if (count(record.h)) asset.h = count(record.h);
  if (count(record.pageCount)) asset.pageCount = count(record.pageCount);
  return { ...base, kind, notebookId, asset };
}

function emptyReport(): Report {
  return { pushed: 0, pulled: 0, conflicts: [], notebooks: new Set() };
}

export class Engine {
  private report = emptyReport();

  constructor(
    private remote: Remote,
    private hooks: EngineHooks = {}
  ) {}

  async round(): Promise<Report> {
    const report = (this.report = emptyReport());
    await this.drainInbox(report);
    for (let pass = 0; pass < PASSES; pass++) {
      const left = await this.push(report);
      if (left === 0) break;
    }
    await this.pull(report);
    return report;
  }

  // a notebook closed since something came for it, nobody else takes it in
  private async drainInbox(report: Report) {
    for (const incoming of await waiting()) {
      if (await this.isOpen(incoming.notebookId)) continue;
      this.note(report, await applyIncoming(incoming));
    }
  }

  private isOpen(notebookId: string): Promise<boolean> {
    return this.hooks.isOpen?.(notebookId) ?? Promise.resolve(false);
  }

  private note(report: Report, applied: Applied) {
    report.conflicts.push(...applied.conflicts);
    if (applied.notebook || applied.pages.length > 0 || applied.removed) report.notebooks.add(applied.notebookId);
  }

  // what came from the server: straight in, or to the tab that has its notebook open
  private async take(incoming: Incoming, report: Report) {
    if (await this.isOpen(incoming.notebookId)) {
      await keepForLater(incoming);
      this.hooks.arrived?.(incoming.notebookId);
      return;
    }
    this.note(report, await applyIncoming(incoming));
  }

  // gives back how many entries are still waiting
  private async push(report: Report): Promise<number> {
    const db = await database();
    const entries = (await db.getAll('outbox')).sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || a.at - b.at);
    let left = 0;
    for (const entry of entries) {
      try {
        if (await this.pushOne(entry)) report.pushed++;
        else left++;
      } catch (err) {
        if (isTransient(err) || isSignedOut(err)) throw err;
        left++;
        console.error('sync: could not send', entry.key, err);
      }
    }
    return left;
  }

  // the outbox entry goes only when it is still the one that was sent
  private async done(entry: OutboxEntry, record: RemoteRecord, pages?: string[]) {
    const db = await database();
    const tx = db.transaction(['outbox', 'remote'], 'readwrite');
    const now = await tx.objectStore('outbox').get(entry.key);
    if (now && now.at === entry.at && now.op === entry.op) void tx.objectStore('outbox').delete(entry.key);
    void tx.objectStore('remote').put({ key: entry.key, pbId: record.id, rev: record.rev, ...(pages ? { pages } : {}) });
    await tx.done;
  }

  private async body(entry: OutboxEntry): Promise<{ body: Body; pages?: string[] } | null> {
    const db = await database();
    if (entry.kind === 'notebook') {
      const notebook = await db.get('notebooks', entry.id);
      return notebook ? { body: notebookBody(notebook), pages: notebook.pages.map((p) => p.id) } : null;
    }
    if (entry.kind === 'page') {
      const page = await db.get('pages', entry.id);
      return page ? { body: pageBody(page) } : null;
    }
    const asset = await db.get('assets', entry.id);
    return asset ? { body: assetBody(asset) } : null;
  }

  // true when it went up, false when it waits for the next pass
  private async pushOne(entry: OutboxEntry): Promise<boolean> {
    const db = await database();
    const collection = COLLECTION[entry.kind];
    const known = await db.get('remote', entry.key);

    if (entry.op === 'delete') {
      if (!known) {
        await db.delete('outbox', entry.key);
        return true;
      }
      const files: Body = entry.kind === 'page' ? { items: null, pts: null } : entry.kind === 'asset' ? { file: null } : {};
      return this.send(entry, () => this.remote.update(collection, known.pbId, { deleted: true, rev: known.rev + 1, ...files }));
    }

    const found = await this.body(entry);
    // gone since, its delete entry took this one's place or follows
    if (!found) {
      const now = await db.get('outbox', entry.key);
      if (now && now.at === entry.at) await db.delete('outbox', entry.key);
      return true;
    }
    const { body, pages } = found;
    if (known) {
      return this.send(entry, () => this.remote.update(collection, known.pbId, { ...body, deleted: false, rev: known.rev + 1 }), pages);
    }
    return this.send(entry, () => this.remote.create(collection, { ...body, localId: entry.id, rev: 1, deleted: false }), pages);
  }

  private async send(entry: OutboxEntry, request: () => Promise<RemoteRecord>, pages?: string[]): Promise<boolean> {
    const collection = COLLECTION[entry.kind];
    const db = await database();
    try {
      const record = await request();
      await this.done(entry, record, pages);
      return true;
    } catch (err) {
      if (!(err instanceof RemoteError)) throw err;
      // changed on another device first, or made there under the same id: that version
      // comes in and is merged, the merge goes up with the next pass
      const known = await db.get('remote', entry.key);
      if ((err.status === 409 && known) || (err.status === 400 && !known)) {
        const record = known ? await this.remote.get(collection, known.pbId) : await this.remote.findByLocalId(collection, entry.id);
        if (!record) throw err;
        await this.take(await incomingOf(this.remote, collection, record), this.report);
        return false;
      }
      // removed on the server for good, it is made again
      if (err.status === 404) {
        await db.delete('remote', entry.key);
        return false;
      }
      throw err;
    }
  }

  private async pull(report: Report) {
    const db = await database();
    for (const collection of PULL_ORDER) {
      const cursorKey = `cursor:${collection}`;
      const since = ((await db.get('meta', cursorKey)) as string | undefined) ?? '';
      let newest = since;
      for (let page = 1; ; page++) {
        const { items, more } = await this.remote.list(collection, since, page);
        for (const record of items) {
          if (record.updated > newest) newest = record.updated;
          const known = await db.get('remote', syncKey(KIND[collection], record.localId));
          if (known && known.rev >= record.rev) continue;
          await this.take(await incomingOf(this.remote, collection, record), report);
          report.pulled++;
        }
        if (!more) break;
      }
      if (newest !== since) await db.put('meta', newest, cursorKey);
    }
  }
}

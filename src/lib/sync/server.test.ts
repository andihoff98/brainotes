// the sync against a real pocketbase with this repo's migrations and hooks. runs only
// when PB_TEST_URL is set, pnpm test:server starts a container for it
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import PocketBase from 'pocketbase';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newNotebook, newPageMeta, type PaperSetup } from '$lib/engine/doc';
import type { Item, Stroke } from '$lib/engine/types';
import { closeDatabase, database, deleteNotebook, getAsset, getNotebook, getPage, importNotebook, putNotebook, writeChanges } from '$lib/storage/db';
import { packItems, unpackItems } from '$lib/storage/pack';
import { Engine } from './engine';
import { PocketBaseRemote, signIn } from './pocketbase';
import { RemoteError, type Auth } from './remote';

const URL = process.env.PB_TEST_URL ?? '';
// the superuser of compose.test.yaml, accounts are made by the server's admin
const ADMIN = { email: 'admin@brainotes.test', password: 'brainotes-test' };

async function makeUser(email: string, password: string): Promise<Auth> {
  const admin = new PocketBase(URL);
  admin.autoCancellation(false);
  await admin.collection('_superusers').authWithPassword(ADMIN.email, ADMIN.password);
  await admin.collection('users').create({ email, password, passwordConfirm: password, verified: true });
  return signIn(URL, email, password);
}
const SETUP: PaperSetup = { style: 'dots', spacing: 12, color: 'white', size: 'a4' };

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

function sync(auth: Auth) {
  return new Engine(new PocketBaseRemote(URL, auth)).round();
}

describe.skipIf(!URL)('sync with a real pocketbase', () => {
  let alice: Auth;
  let bob: Auth;

  beforeAll(async () => {
    const run = Date.now().toString(36);
    alice = await makeUser(`alice-${run}@brainotes.test`, 'alice-password');
    bob = await makeUser(`bob-${run}@brainotes.test`, 'bob-password');
  });

  beforeEach(async () => {
    browsers.clear();
    await on('a');
  });

  it('lets nobody make an account through the api', async () => {
    const anyone = new PocketBase(URL);
    await expect(
      anyone.collection('users').create({ email: 'someone@brainotes.test', password: 'some-password', passwordConfirm: 'some-password' })
    ).rejects.toMatchObject({ status: 403 });
  });

  it('signs in again with the password', async () => {
    const again = await signIn(URL, alice.email, 'alice-password');
    expect(again.userId).toBe(alice.userId);
    await expect(signIn(URL, alice.email, 'wrong')).rejects.toBeInstanceOf(RemoteError);
  });

  it('sends a notebook with ink and a pdf, another browser of the same account gets it', async () => {
    const nb = newNotebook('paper', 'Physics', SETUP);
    nb.pages.push(newPageMeta('paper', SETUP));
    const pdf = new Blob(['%PDF-1.4 test'], { type: 'application/pdf' });
    await importNotebook(
      nb,
      [await pageRecord(nb.pages[0].id, nb.id, [stroke(0), stroke(20)])],
      [{ id: `pdf-${nb.id}`, notebookId: nb.id, kind: 'pdf', name: 'a.pdf', type: 'application/pdf', blob: pdf, pageCount: 1 }]
    );
    expect((await sync(alice)).pushed).toBe(3);
    expect(await (await database()).count('outbox')).toBe(0);

    await on('b');
    await sync(alice);
    const got = await getNotebook(nb.id);
    expect(got?.name).toBe('Physics');
    expect(got?.pages.map((p) => p.id)).toEqual(nb.pages.map((p) => p.id));
    const ink = await itemsOf(nb.pages[0].id);
    expect(ink).toHaveLength(2);
    expect(Array.from((ink![0] as Stroke).pts)).toEqual([0, 0, 0.5, 10, 5, 0.5]);
    expect(await (await getAsset(`pdf-${nb.id}`))?.blob.text()).toBe('%PDF-1.4 test');
  });

  it('shows one account nothing of another', async () => {
    const nb = newNotebook('paper', 'Private', SETUP);
    await importNotebook(nb, []);
    await sync(alice);
    const known = await (await database()).get('remote', `notebook:${nb.id}`);

    await on('bob');
    await sync(bob);
    expect(await getNotebook(nb.id)).toBeUndefined();
    const asBob = new PocketBaseRemote(URL, bob);
    await expect(asBob.get('notebooks', known!.pbId)).rejects.toMatchObject({ status: 404 });
    await expect(asBob.update('notebooks', known!.pbId, { name: 'taken', rev: known!.rev + 1 })).rejects.toMatchObject({ status: 404 });
    // and can not make records in her name
    const remote = new PocketBaseRemote(URL, bob);
    await expect(
      (remote as unknown as { pb: { collection(c: string): { create(b: object): Promise<unknown> } } }).pb
        .collection('notebooks')
        .create({ owner: alice.userId, localId: 'x', rev: 1 })
    ).rejects.toMatchObject({ status: 400 });
  });

  it('refuses a change that does not build on the newest version', async () => {
    const nb = newNotebook('paper', 'Versions', SETUP);
    await importNotebook(nb, []);
    await sync(alice);
    const known = (await (await database()).get('remote', `notebook:${nb.id}`))!;
    const remote = new PocketBaseRemote(URL, alice);
    const next = await remote.update('notebooks', known.pbId, { name: 'v2', rev: known.rev + 1 });
    expect(next.rev).toBe(known.rev + 1);
    await expect(remote.update('notebooks', known.pbId, { name: 'stale', rev: known.rev + 1 })).rejects.toMatchObject({ status: 409 });
    expect((await remote.get('notebooks', known.pbId)).name).toBe('v2');
  });

  it('keeps both versions of a page written on two browsers', async () => {
    const nb = newNotebook('paper', 'Shared', SETUP);
    const page = nb.pages[0].id;
    await importNotebook(nb, [await pageRecord(page, nb.id, [stroke(0)])]);
    await sync(alice);
    await on('b');
    await sync(alice);
    await writeChanges({ pages: [await pageRecord(page, nb.id, [stroke(0), stroke(1)])], deleted: [] });
    await sync(alice);

    await on('a');
    await writeChanges({ pages: [await pageRecord(page, nb.id, [stroke(0), stroke(2), stroke(3)])], deleted: [] });
    const report = await sync(alice);
    expect(report.conflicts).toHaveLength(1);
    const { copy } = report.conflicts[0];
    expect((await getNotebook(nb.id))?.pages.map((p) => p.id)).toEqual([page, copy]);
    expect(await itemsOf(page)).toHaveLength(2);
    expect(await itemsOf(copy)).toHaveLength(3);

    await on('b');
    await sync(alice);
    expect((await getNotebook(nb.id))?.pages.map((p) => p.id)).toEqual([page, copy]);
    expect(await itemsOf(copy)).toHaveLength(3);
  });

  it('merges page lists and names changed on two browsers', async () => {
    const nb = newNotebook('paper', 'List', SETUP);
    nb.pages.push(newPageMeta('paper', SETUP));
    const second = nb.pages[1].id;
    await importNotebook(nb, []);
    await sync(alice);
    await on('b');
    await sync(alice);

    const fromB = (await getNotebook(nb.id))!;
    const added = newPageMeta('paper', SETUP);
    fromB.pages.push(added);
    fromB.name = 'Renamed on b';
    fromB.updatedAt = Date.now() + 1000;
    await putNotebook(fromB);
    await sync(alice);

    await on('a');
    const fromA = (await getNotebook(nb.id))!;
    const mine = newPageMeta('paper', SETUP);
    fromA.pages = [fromA.pages[1], mine];
    fromA.updatedAt = Date.now();
    await putNotebook(fromA);
    await sync(alice);
    const merged = (await getNotebook(nb.id))!;
    expect(merged.name).toBe('Renamed on b');
    expect(merged.pages.map((p) => p.id)).toEqual([second, mine.id, added.id]);

    await on('b');
    await sync(alice);
    expect((await getNotebook(nb.id))!.pages.map((p) => p.id)).toEqual([second, mine.id, added.id]);
  });

  it('removes a deleted notebook on the other browser and empties its files on the server', async () => {
    const nb = newNotebook('paper', 'Gone', SETUP);
    await importNotebook(nb, [await pageRecord(nb.pages[0].id, nb.id, [stroke(0)])]);
    await sync(alice);
    const pageKnown = (await (await database()).get('remote', `page:${nb.pages[0].id}`))!;
    await on('b');
    await sync(alice);

    await on('a');
    await deleteNotebook(nb.id);
    await sync(alice);
    const tombstone = await new PocketBaseRemote(URL, alice).get('pages', pageKnown.pbId);
    expect(tombstone.deleted).toBe(true);
    expect(tombstone.items).toBe('');

    await on('b');
    await sync(alice);
    expect(await getNotebook(nb.id)).toBeUndefined();
    expect(await getPage(nb.pages[0].id)).toBeUndefined();
  });
});

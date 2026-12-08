// the sync server through the pocketbase sdk. only imported once a server is set,
// so the app without sync never loads it

import PocketBase, { BaseAuthStore, ClientResponseError, type RecordModel } from 'pocketbase';
import { RemoteError, type Auth, type Body, type Collection, type Page, type Remote, type RemoteRecord } from './remote';

const PER_PAGE = 200;
// a file token lasts a few minutes on the server, a new one is asked for well before
const FILE_TOKEN_AGE = 60_000;

function trimUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

// the token lives in brainotes-sync, so the sdk only keeps it in memory
function client(server: string, auth?: Auth): PocketBase {
  const pb = new PocketBase(trimUrl(server), new BaseAuthStore());
  // the sync asks for several files and pages at once, none of them may cancel another
  pb.autoCancellation(false);
  if (auth) pb.authStore.save(auth.token, { id: auth.userId, email: auth.email, collectionId: '', collectionName: 'users' });
  return pb;
}

function remoteError(err: unknown): unknown {
  if (!(err instanceof ClientResponseError)) return err;
  // status 0 is a server that can not be reached
  const message = err.status === 0 ? 'The sync server can not be reached' : err.message || `The sync server answered ${err.status}`;
  return new RemoteError(err.status, message);
}

async function guard<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (err) {
    throw remoteError(err);
  }
}

function authOf(token: string, record: RecordModel): Auth {
  return { token, userId: record.id, email: String(record.email ?? '') };
}

export async function signIn(server: string, email: string, password: string): Promise<Auth> {
  const pb = client(server);
  const answer = await guard(pb.collection('users').authWithPassword(email, password));
  return authOf(answer.token, answer.record);
}

// a token lasts a while, every refresh starts that time again
export async function refreshAuth(server: string, auth: Auth): Promise<Auth> {
  const answer = await guard(client(server, auth).collection('users').authRefresh());
  return authOf(answer.token, answer.record);
}

function asRecord(model: RecordModel): RemoteRecord {
  return model as unknown as RemoteRecord;
}

export class PocketBaseRemote implements Remote {
  private pb: PocketBase;
  private fileToken = '';
  private fileTokenAt = 0;

  constructor(
    server: string,
    private auth: Auth
  ) {
    this.pb = client(server, auth);
  }

  get userId(): string {
    return this.auth.userId;
  }

  // a refreshed token of the same account
  useAuth(auth: Auth) {
    this.auth = auth;
    this.pb.authStore.save(auth.token, { id: auth.userId, email: auth.email, collectionId: '', collectionName: 'users' });
  }

  async list(collection: Collection, since: string, page: number): Promise<Page> {
    const answer = await guard(
      this.pb.collection(collection).getList(page, PER_PAGE, {
        sort: 'updated,id',
        skipTotal: true,
        ...(since ? { filter: this.pb.filter('updated >= {:since}', { since }) } : {})
      })
    );
    return { items: answer.items.map(asRecord), more: answer.items.length === PER_PAGE };
  }

  async get(collection: Collection, pbId: string): Promise<RemoteRecord> {
    return asRecord(await guard(this.pb.collection(collection).getOne(pbId)));
  }

  async findByLocalId(collection: Collection, localId: string): Promise<RemoteRecord | null> {
    const answer = await guard(
      this.pb.collection(collection).getList(1, 1, { filter: this.pb.filter('localId = {:localId}', { localId }), skipTotal: true })
    );
    return answer.items[0] ? asRecord(answer.items[0]) : null;
  }

  async create(collection: Collection, body: Body): Promise<RemoteRecord> {
    return asRecord(await guard(this.pb.collection(collection).create({ ...body, owner: this.auth.userId })));
  }

  async update(collection: Collection, pbId: string, body: Body): Promise<RemoteRecord> {
    return asRecord(await guard(this.pb.collection(collection).update(pbId, body)));
  }

  // files are protected, a short lived token opens them
  async file(record: RemoteRecord, field: string): Promise<Blob> {
    const name = record[field];
    if (typeof name !== 'string' || !name) return new Blob([]);
    if (!this.fileToken || Date.now() - this.fileTokenAt > FILE_TOKEN_AGE) {
      this.fileToken = await guard(this.pb.files.getToken());
      this.fileTokenAt = Date.now();
    }
    const url = this.pb.files.getURL(record, name, { token: this.fileToken });
    let response: Response;
    try {
      response = await fetch(url);
    } catch {
      throw new RemoteError(0, 'The sync server can not be reached');
    }
    if (!response.ok) throw new RemoteError(response.status, `A file could not be downloaded (${response.status})`);
    return response.blob();
  }

  // any change calls back, the engine pulls to see what it was. the sdk reconnects by itself
  subscribe(collections: Collection[], changed: () => void): () => void {
    let closed = false;
    const offs: (() => Promise<void>)[] = [];
    for (const c of collections) {
      this.pb
        .collection(c)
        .subscribe('*', () => changed())
        .then(
          (off) => {
            if (closed) void off().catch(() => {});
            else offs.push(off);
          },
          () => {}
        );
    }
    return () => {
      closed = true;
      for (const off of offs) void off().catch(() => {});
      this.pb.realtime.unsubscribe().catch(() => {});
    };
  }
}

// what the sync needs from a server. the engine talks to the Remote interface only:
// the app gives it pocketbase (./pocketbase.ts, loaded once a server is set), tests
// give it a server in memory

export type Collection = 'notebooks' | 'pages' | 'assets';

export interface RemoteRecord {
  id: string;
  collectionId: string;
  localId: string;
  rev: number;
  deleted: boolean;
  updated: string;
  [field: string]: unknown;
}

export interface Page {
  items: RemoteRecord[];
  more: boolean;
}

export interface Remote {
  readonly userId: string;
  // records changed at or after since, oldest first
  list(collection: Collection, since: string, page: number): Promise<Page>;
  get(collection: Collection, pbId: string): Promise<RemoteRecord>;
  findByLocalId(collection: Collection, localId: string): Promise<RemoteRecord | null>;
  create(collection: Collection, body: Body): Promise<RemoteRecord>;
  update(collection: Collection, pbId: string, body: Body): Promise<RemoteRecord>;
  file(record: RemoteRecord, field: string): Promise<Blob>;
}

// fields of a record, a blob goes up as a file, null empties a field
export type Body = Record<string, string | number | boolean | null | object | Blob>;

// status 0 means the server could not be reached
export class RemoteError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export interface Auth {
  token: string;
  userId: string;
  email: string;
}

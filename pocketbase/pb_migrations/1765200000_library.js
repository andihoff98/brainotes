/// <reference path="../pb_data/types.d.ts" />

// the library of brainotes: notebooks, their pages and their files (pdfs and images).
// every record belongs to one user and only that user sees it. localId is the id the
// app gave it, rev counts its versions (see pb_hooks/rev.pb.js) and deleted keeps a
// removed record around, so every device learns that it is gone

const OWNER_ONLY = 'owner = @request.auth.id';
const CREATE = '@request.auth.id != "" && @request.body.owner = @request.auth.id';
const UPDATE = 'owner = @request.auth.id && (@request.body.owner:isset = false || @request.body.owner = @request.auth.id)';

const MB = 1024 * 1024;

function common(users) {
  return [
    { type: 'relation', name: 'owner', required: true, collectionId: users.id, maxSelect: 1, cascadeDelete: true },
    { type: 'text', name: 'localId', required: true, max: 64 },
    { type: 'number', name: 'rev', onlyInt: true, min: 0 },
    { type: 'bool', name: 'deleted' },
    { type: 'autodate', name: 'created', onCreate: true, onUpdate: false },
    { type: 'autodate', name: 'updated', onCreate: true, onUpdate: true }
  ];
}

function file(name, maxSize) {
  return { type: 'file', name, maxSelect: 1, maxSize, protected: true };
}

function collection(users, name, fields) {
  return new Collection({
    type: 'base',
    name,
    listRule: OWNER_ONLY,
    viewRule: OWNER_ONLY,
    createRule: CREATE,
    updateRule: UPDATE,
    deleteRule: OWNER_ONLY,
    fields: [...common(users), ...fields],
    indexes: [
      `CREATE UNIQUE INDEX idx_${name}_owner_local ON ${name} (owner, localId)`,
      `CREATE INDEX idx_${name}_updated ON ${name} (updated)`
    ]
  });
}

migrate(
  (app) => {
    const users = app.findCollectionByNameOrId('users');

    app.save(
      collection(users, 'notebooks', [
        { type: 'text', name: 'name', max: 200 },
        { type: 'text', name: 'kind', max: 16 },
        // pages (sizes, paper, pdf backgrounds) in order, refs, tex and createdAt
        { type: 'json', name: 'meta', maxSize: 4 * MB },
        { type: 'number', name: 'updatedAt', onlyInt: true }
      ])
    );

    app.save(
      collection(users, 'pages', [
        { type: 'text', name: 'notebookId', max: 64 },
        // the two blobs of the app's page record: items as json and all points as float32
        file('items', 64 * MB),
        file('pts', 64 * MB),
        { type: 'number', name: 'updatedAt', onlyInt: true }
      ])
    );

    app.save(
      collection(users, 'assets', [
        { type: 'text', name: 'notebookId', max: 64 },
        { type: 'text', name: 'kind', max: 16 },
        { type: 'text', name: 'name', max: 300 },
        { type: 'text', name: 'type', max: 120 },
        file('file', 256 * MB),
        { type: 'number', name: 'w' },
        { type: 'number', name: 'h' },
        { type: 'number', name: 'pageCount', onlyInt: true }
      ])
    );
  },
  (app) => {
    for (const name of ['assets', 'pages', 'notebooks']) {
      app.delete(app.findCollectionByNameOrId(name));
    }
  }
);

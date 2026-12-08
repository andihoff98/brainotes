/// <reference path="../pb_data/types.d.ts" />

// accounts are made by whoever runs the server, in the dashboard or with the api as a
// superuser. nobody signs up through the app

migrate(
  (app) => {
    const users = app.findCollectionByNameOrId('users');
    users.createRule = null;
    app.save(users);
  },
  (app) => {
    const users = app.findCollectionByNameOrId('users');
    users.createRule = '';
    app.save(users);
  }
);

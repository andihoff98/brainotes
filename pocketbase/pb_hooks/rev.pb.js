/// <reference path="../pb_data/types.d.ts" />

// every change to a synced record says which version it builds on: it sends rev as
// one more than the rev it last saw. a record that was changed in the meantime by
// another device answers 409, and that device fetches it and merges first

onRecordCreateRequest(
  (e) => {
    if (e.record.getInt('rev') < 1) e.record.set('rev', 1);
    e.next();
  },
  'notebooks',
  'pages',
  'assets',
  'presets',
  'settings'
);

onRecordUpdateRequest(
  (e) => {
    const stored = e.record.original().getInt('rev');
    const sent = e.record.getInt('rev');
    if (sent !== stored + 1) {
      throw new ApiError(409, 'The record was changed on another device.', { rev: stored });
    }
    e.next();
  },
  'notebooks',
  'pages',
  'assets',
  'presets',
  'settings'
);

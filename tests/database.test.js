import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { database } from '../server/database.js';

test('SQLite survives reopening and supports search, rename, and delete', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clariveyra-'));
  const path = join(dir, 'test.db');
  let store;
  try {
    store = database(path);
    const chat = store.create();
    const turn = { id: 'turn-id', prompt: 'Build an agent', provider: 'azure', action: 'clarify', cards: [{ questions: [{ text: 'Target workflow?' }] }] };
    store.save(chat, turn);
    store.close();
    store = database(path);
    assert.deepEqual(store.get(chat.id).turns, [turn]);
    assert.equal(store.list('AGENT')[0].title, 'Build an agent');
    assert.equal(store.rename(chat.id, 'Project').title, 'Project');
    assert.deepEqual(store.list('build').map(result => result.id), [chat.id]);
    store.delete(chat.id);
    assert.equal(store.get(chat.id), undefined);
    assert.deepEqual(store.list(), []);
  } finally {
    store?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

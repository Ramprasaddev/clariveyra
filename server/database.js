import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const migrations = [
  {
    version: 1,
    sql: 'CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);' +
      'CREATE TABLE turns (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, position INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(conversation_id, position));',
  },
];

export function database(path) {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL');
  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  transaction(() => {
    const { user_version } = db.prepare('PRAGMA user_version').get();
    for (const migration of migrations.filter(item => item.version > user_version)) {
      db.exec(migration.sql);
      db.exec('PRAGMA user_version = ' + migration.version);
    }
  });
  const conversations = db.prepare('SELECT * FROM conversations ORDER BY updated_at DESC');
  const find = db.prepare('SELECT * FROM conversations WHERE id = ?');
  const turns = db.prepare('SELECT data FROM turns WHERE conversation_id = ? ORDER BY position');
  return {
    list(search = '') {
      const query = search.toLowerCase();
      return conversations.all().filter(chat => chat.title.toLowerCase().includes(query) || turns.all(chat.id).some(row => JSON.parse(row.data).prompt.toLowerCase().includes(query)));
    },
    get(id) {
      const chat = find.get(id);
      return chat && { ...chat, turns: turns.all(id).map(row => JSON.parse(row.data)) };
    },
    create() {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      db.prepare('INSERT INTO conversations VALUES (?, ?, ?, ?)').run(id, 'New conversation', now, now);
      return this.get(id);
    },
    rename(id, title) {
      db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?').run(title, new Date().toISOString(), id);
      return this.get(id);
    },
    delete(id) {
      db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
    },
    save(chat, turn, replaceId) {
      transaction(() => {
        const index = replaceId ? chat.turns.findIndex(previous => previous.id === replaceId) : chat.turns.length;
        if (replaceId) db.prepare('UPDATE turns SET id = ?, data = ? WHERE conversation_id = ? AND position = ?').run(turn.id, JSON.stringify(turn), chat.id, index);
        else db.prepare('INSERT INTO turns VALUES (?, ?, ?, ?)').run(turn.id, chat.id, index, JSON.stringify(turn));
        const title = !chat.turns.length && chat.title === 'New conversation' ? turn.prompt.replace(/\s+/g, ' ').slice(0, 70) : chat.title;
        db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?').run(title, new Date().toISOString(), chat.id);
      });
      return this.get(chat.id);
    },
    close: () => db.close(),
  };
}

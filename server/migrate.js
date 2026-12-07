import { database } from './database.js';

const store = database(process.env.DATABASE_PATH || './data/clarifyai.db');
store.close();
console.log('ClariVeyra database is ready.');

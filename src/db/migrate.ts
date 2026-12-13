import { closeDb, getDb } from './index.js';
import { config } from '../config.js';

/** Create or update the SQLite schema, then report what is there. */
const db = getDb();
const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all() as Array<{ name: string }>;

console.log(`Database: ${config.dataDir}/assistant.db`);
console.log(`Tables (${tables.length}):`);
for (const table of tables) {
  const count = (db.prepare(`SELECT COUNT(*) AS n FROM "${table.name}"`).get() as { n: number }).n;
  console.log(`  ${table.name.padEnd(22)} ${count} rows`);
}
closeDb();

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

// Supabase puts every table in "public" on a public API. All tables were
// locked on this day; any table created later must lock itself in its own file.
const LOCKED_ON = '2026-12-22';
const dir = new URL('../../prisma/sql/', import.meta.url);

test('every new table turns on Row-Level Security', () => {
  const open: string[] = [];
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.sql') && name >= LOCKED_ON)) {
    const sql = readFileSync(new URL(file, dir), 'utf8');
    const locked = new Set([...sql.matchAll(/ALTER TABLE\s+(?:public\.)?"(\w+)"\s+ENABLE ROW LEVEL SECURITY/gi)].map((m) => m[1]));
    for (const m of sql.matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(?:public\.)?"(\w+)"/gi)) {
      if (!locked.has(m[1])) open.push(`${file}: ${m[1]}`);
    }
  }
  assert.deepEqual(open, []);
});

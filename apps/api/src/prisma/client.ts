import { PrismaClient } from '@prisma/client';
import { join } from 'node:path';

// Phase 0 default: a local sqlite file. Resolved to an absolute path
// deliberately — Prisma's CLI resolves a *relative* "file:" datasource url
// against the schema.prisma file's directory, not the process cwd, which
// silently produces a different db file than this runtime client would
// open with the same relative string. An absolute path removes that
// ambiguity for both. Overridable with a real DATABASE_URL once Phase 1
// moves to Postgres.
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = `file:${join(process.cwd(), 'prisma', 'dev.db')}`;
}

export const prisma = new PrismaClient();

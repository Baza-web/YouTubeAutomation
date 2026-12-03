import { PrismaClient } from '@prisma/client';

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set — point it at the Supabase project (see docs/phase1-publishing.md).');
}

// Reuse one client across hot-reloads/serverless invocations instead of
// exhausting the Supabase pooler's connection limit with a fresh client
// per request.
const globalForPrisma = globalThis as unknown as { __bazaPrisma?: PrismaClient };

export const prisma = globalForPrisma.__bazaPrisma ?? new PrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.__bazaPrisma = prisma;
}

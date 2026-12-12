import { PrismaClient } from '@prisma/client'
import { createGuardedClient } from './database-guard'

// Standard Next.js dev-mode singleton pattern — without this, hot reload
// creates a new PrismaClient (and a new DB connection pool) on every file
// change, quickly exhausting Postgres connection limits.
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient }

// Outside Production the client is created only if DATABASE_URL points at an
// approved Staging project (see lib/database-guard.ts); otherwise the first
// database call throws and no connection is ever opened.
export const prisma: PrismaClient = createGuardedClient(() => {
  const client =
    globalForPrisma.prisma ??
    new PrismaClient({
      log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    })
  if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = client
  return client
})

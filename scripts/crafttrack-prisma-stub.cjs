// Test-only stand-in for lib/prisma.ts: forwards to the in-memory fake database a test installs on globalThis.
// Used through a jiti alias, so no real database client (and no connection) can ever be created by these tests.
module.exports = {
  prisma: new Proxy({}, { get: (_t, prop) => globalThis.__ctFakePrisma?.[prop] }),
}

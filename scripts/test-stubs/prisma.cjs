// Test stub for "@/lib/prisma": hands the route the throwaway-database client created by the test.
module.exports = { get prisma() { return globalThis.__TEST_PRISMA__ } }

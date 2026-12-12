// The fake db must run the SAME guarded statement the app uses; it is read from the real source so they cannot drift.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../lib/crafttrack/samples/sample-dispatch.ts'), 'utf8')
const m = /GUARDED_DISPATCH_QUANTITY_SQL =\s*((?:\s*'[^']*'\s*\+?)+)/.exec(src)
if (!m) throw new Error('GUARDED_DISPATCH_QUANTITY_SQL not found')
export const GUARDED_SQL_PLACEHOLDER = { sql: [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]).join('') }

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const customerPage = readFileSync('app/admin/crafttrack/(dashboard)/customers/page.tsx', 'utf8')
const ordersPage = readFileSync('app/admin/crafttrack/(dashboard)/page.tsx', 'utf8')
const actions = readFileSync('components/crafttrack/admin/ProductionOrderRowActions.tsx', 'utf8')
const route = readFileSync('app/api/admin/crafttrack/orders/[orderId]/route.ts', 'utf8')

assert.match(customerPage, /sampleOrders: true/)
assert.match(customerPage, /header: 'Production orders'/)
assert.match(customerPage, /header: 'Sample orders'/)
assert.match(ordersPage, /ProductionOrderRowActions/)
assert.match(ordersPage, /header: 'Actions'/)
assert.match(actions, />Edit<\//)
assert.match(actions, /Delete/)
assert.match(actions, /router\.refresh\(\)/)
assert.match(route, /export async function DELETE/)
assert.match(route, /requireAdminSession\(\)/)
assert.match(route, /notifications: \{ where: \{ status: 'SENT' \}/)
assert.match(route, /publishedAt/)
assert.match(route, /isolationLevel: 'Serializable'/)
console.log('CraftTrack customer counts and production order action tests passed.')

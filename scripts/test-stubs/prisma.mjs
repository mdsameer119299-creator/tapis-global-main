// Test double for @/lib/prisma — state lives in globalThis.__authTest.
const t = () => globalThis.__authTest
const ci = (a, b) => String(a).toLowerCase() === String(b).toLowerCase()
const guard = () => { if (t().dbError) throw new Error('db down') }
const findMany = (list) => async ({ where, take }) => {
  guard()
  return t()[list].filter((r) => ci(r.email, where.email.equals)).slice(0, take)
}
export const prisma = {
  adminUser: { findMany: findMany('admins') },
  customer: {
    findMany: findMany('customers'),
    findUniqueOrThrow: async ({ where }) => { guard(); return t().customers.find((c) => c.id === where.id) },
    update: async ({ where, data }) => {
      if (t().updateError) throw new Error('update failed')
      t().log.push('update')
      Object.assign(t().customers.find((c) => c.id === where.id), data)
    },
  },
  order: {
    findUnique: async ({ where }) => {
      guard()
      const o = t().orders.find((x) => x.orderNumber === where.orderNumber)
      return o ? { ...o, customer: t().customers.find((c) => c.id === o.customerId) } : null
    },
  },
  adminPasswordResetToken: { deleteMany: async () => {}, create: async () => { t().log.push('reset-token-created') } },
  $transaction: async (ops) => ops,
}

const t = () => globalThis.__authTest
async function sign(kind) { t().log.push('sign'); if (t().failSign) throw new Error('CRAFTTRACK_SESSION_SECRET is not set'); return `${kind}-token` }
export const signAdminSession = () => sign('admin')
export const signCustomerSession = () => sign('customer')

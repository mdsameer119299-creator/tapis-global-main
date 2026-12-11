const t = () => globalThis.__authTest
function set(response, token) { t().log.push('cookie'); if (t().failCookie) throw new Error('cookie failed'); response.cookies.set('s', token) }
export const setAdminSessionCookie = set
export const setCustomerSessionCookie = set

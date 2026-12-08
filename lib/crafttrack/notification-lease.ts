// Shared, dependency-free rule for how long a PENDING notification counts as
// "another request is sending this right now". Used by the server (the atomic
// claim and the retry route) and by the admin UI, so all of them agree.

/** After this long a PENDING row is presumed abandoned: a serverless function
 * cannot run this long, so its sender must have died before recording a result. */
export const PENDING_LEASE_MS = 5 * 60 * 1000

/** True when a PENDING notification's lease has run out and it may be claimed
 * again. `sentAt` is the lease start (set whenever a row is moved to PENDING).
 * The exact same comparison (strictly older than the lease) is used by the
 * database claim in claimNotification; that atomic UPDATE is authoritative, this
 * helper only lets callers refuse or label a row without touching it. */
export function isLeaseExpired(sentAt: Date | string, now: Date = new Date()): boolean {
  return new Date(sentAt).getTime() < now.getTime() - PENDING_LEASE_MS
}

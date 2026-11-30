import { revalidateTag, unstable_cache } from "next/cache"
import { db } from "@/lib/server/db"

/**
 * Whether someone pressed "Refresh now", for the GPU PC's check every 5 minutes (app/api/ingest/request).
 *
 * The answer is kept in Vercel's shared cache, so a routine check doesn't touch the database: Neon only
 * suspends a database after 5 minutes without queries, and a check every 5 minutes would keep it awake
 * (and billed) around the clock. The cache is cleared whenever the request changes (pressed, withdrawn,
 * claimed, put back) or the PC's "still checking" note is written, and the next check reads the database once.
 */
export const REQUEST_TAG = "refresh-request"
/** how often the PC's "still checking" note is written (the Admin page shows it); also the cache's longest life */
export const HEARTBEAT_MS = 6 * 3600_000

export interface RequestState {
  requestedAt: string | null
  checkAt: string | null
  checkHost: string | null
}

async function fromDb(): Promise<RequestState> {
  const m = await db().siteMeta.findUnique({
    where: { id: 1 },
    select: { refreshRequestedAt: true, requestCheckAt: true, requestCheckHost: true },
  })
  return {
    requestedAt: m?.refreshRequestedAt?.toISOString() ?? null,
    checkAt: m?.requestCheckAt?.toISOString() ?? null,
    checkHost: m?.requestCheckHost ?? null,
  }
}

const cached = unstable_cache(fromDb, ["refresh-request-state-v1"], {
  tags: [REQUEST_TAG],
  // a safety net: even if a clear were missed, a stale answer lasts at most this long
  revalidate: HEARTBEAT_MS / 1000,
})

export async function readRequestState(): Promise<RequestState> {
  try {
    return await cached()
  } catch (e) {
    // outside a Next.js request (the tests) there is no cache: read the database directly
    if (e instanceof Error && /incrementalCache|static generation store|outside a request/i.test(e.message)) return fromDb()
    throw e
  }
}

/** After any change to the request or the PC's note: the next check reads the database. */
export function requestChanged(): void {
  try {
    revalidateTag(REQUEST_TAG, { expire: 0 })
  } catch {
    // outside a request (tests, scripts) there is no cache to clear
  }
}

import "server-only"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { get, put } from "@vercel/blob"

/**
 * Where posting PDFs are kept: Vercel Blob (a private store, BLOB_READ_WRITE_TOKEN), or a folder on disk
 * (SNAPSHOT_DIR) for local development and the tests. Neither set: snapshots are off.
 */
export const MAX_SNAPSHOT_BYTES = 4_000_000   // Vercel functions take request bodies up to about 4.5 MB

export function snapshotStore(): "blob" | "disk" | null {
  if (process.env.BLOB_READ_WRITE_TOKEN) return "blob"
  if (process.env.SNAPSHOT_DIR) return "disk"
  return null
}

/** stores one PDF and returns its path; the name is random so a path can't be guessed */
export async function storeSnapshot(postingId: string, pdf: Uint8Array): Promise<string> {
  const name = `postings/${postingId}/${Date.now()}-${crypto.randomUUID()}.pdf`
  if (snapshotStore() === "blob") {
    const r = await put(name, Buffer.from(pdf), { access: "private", contentType: "application/pdf", addRandomSuffix: false })
    return r.pathname
  }
  const dir = process.env.SNAPSHOT_DIR!
  await mkdir(join(dir, "postings", postingId), { recursive: true })
  await writeFile(join(dir, name), pdf)
  return name
}

/** the stored PDF, or null if it isn't there */
export async function readSnapshot(pathname: string): Promise<ReadableStream<Uint8Array> | Uint8Array | null> {
  if (snapshotStore() === "blob") {
    const r = await get(pathname, { access: "private" })
    return r?.stream ?? null
  }
  if (!process.env.SNAPSHOT_DIR || pathname.includes("..")) return null
  try {
    return new Uint8Array(await readFile(join(process.env.SNAPSHOT_DIR, pathname)))
  } catch {
    return null
  }
}

import { z } from "zod"
import { refuseIngest } from "@/lib/server/ingest-auth"
import { db } from "@/lib/server/db"
import { MAX_SNAPSHOT_BYTES, snapshotStore, storeSnapshot } from "@/lib/server/snapshots"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * PDFs of posting pages, taken by the PC (scraper/snapshot.py) so there's a record after a posting comes down.
 *
 *   GET  /api/ingest/snapshots?limit=40      open internships that have no PDF yet: id, link, title, company
 *   POST /api/ingest/snapshots?id=<posting>  the PDF as the body (Content-Type: application/pdf, under 4 MB)
 *   Authorization: Bearer $SCRAPER_INGEST_TOKEN
 *
 * One PDF per posting: the first one taken is kept.
 */
export async function GET(req: Request) {
  const refused = refuseIngest(req)
  if (refused) return refused
  if (!snapshotStore()) return Response.json({ error: "No file storage: set BLOB_READ_WRITE_TOKEN (a private Vercel Blob store)." }, { status: 503 })
  const limit = Math.min(200, Math.max(1, Number(new URL(req.url).searchParams.get("limit")) || 40))
  const have = await db().snapshot.findMany({ select: { postingId: true } })
  const rows = await db().posting.findMany({
    where: { kind: "internship", state: "live", closed: false, id: { notIn: have.map((s) => s.postingId) } },
    select: { id: true, url: true, title: true, company: true },
    orderBy: { posted: "desc" },
    take: limit,
  })
  return Response.json({ postings: rows.filter((r) => r.url.startsWith("http")) })
}

export async function POST(req: Request) {
  const refused = refuseIngest(req)
  if (refused) return refused
  if (!snapshotStore()) return Response.json({ error: "No file storage: set BLOB_READ_WRITE_TOKEN (a private Vercel Blob store)." }, { status: 503 })
  const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).safeParse(new URL(req.url).searchParams.get("id"))
  if (!id.success) return Response.json({ error: "Pass the posting's id: ?id=..." }, { status: 400 })
  const posting = await db().posting.findUnique({ where: { id: id.data }, select: { id: true, url: true } })
  if (!posting) return Response.json({ error: "No such posting." }, { status: 404 })
  if (await db().snapshot.findUnique({ where: { postingId: id.data } })) return Response.json({ ok: true, kept: "existing" })
  const pdf = new Uint8Array(await req.arrayBuffer())
  if (pdf.length > MAX_SNAPSHOT_BYTES) return Response.json({ error: "The PDF is over 4 MB." }, { status: 413 })
  if (pdf.length < 1000 || new TextDecoder().decode(pdf.slice(0, 5)) !== "%PDF-") return Response.json({ error: "That isn't a PDF." }, { status: 400 })
  const pathname = await storeSnapshot(id.data, pdf)
  await db().snapshot.create({ data: { postingId: id.data, pathname, bytes: pdf.length, url: posting.url } })
  return Response.json({ ok: true, bytes: pdf.length })
}

import { db } from "@/lib/server/db"
import { getViewer, isStaff } from "@/lib/server/access"
import { readSnapshot } from "@/lib/server/snapshots"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * The saved PDF of a posting's page, opened in the browser.
 *   GET /api/snapshots/<posting id>
 * Staff and admins can open any. A student can open one for a role that is on the board now, or one she applied to.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  const v = await getViewer()
  if (!v || v.status !== "active") return new Response("Sign in to see this.", { status: 401 })
  const s = await db().snapshot.findUnique({ where: { postingId: id } })
  const allowed = s && (isStaff(v.role)
    || (await db().posting.count({ where: { id, kind: "internship", state: "live" } })) > 0
    || (await db().application.count({ where: { postingId: id, userId: v.id } })) > 0)
  if (!s || !allowed) return new Response("Not found.", { status: 404 })
  const body = await readSnapshot(s.pathname)
  if (!body) return new Response("Not found.", { status: 404 })
  return new Response(body as BodyInit, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="posting-${id}.pdf"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  })
}

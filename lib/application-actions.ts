"use server"

/**
 * Staff view of who applied to what. Reads the Application table, which keeps its own copy of each
 * role, so roles that have since expired, been taken down or been deleted for good still show up.
 */
import { db } from "@/lib/server/db"
import { requireStaff } from "@/lib/server/access"
import { toJob } from "@/lib/server/postings"
import { ROLLING_DAYS, addDays, applyBy, isLive, iso, parse } from "@/lib/data"
import type { Posting } from "@/lib/generated/prisma/client"
import type { AppliedRole, StudentApplications } from "@/lib/types"

// a moment as a calendar day where the program is (UCSF), not in the server's UTC
const localDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" })

/** Where a role stands now: still open (and until when), or when and how it closed. */
function standing(p: Posting | undefined): Pick<AppliedRole, "state" | "applyBy" | "closed"> {
  if (!p) return { state: "removed", closed: { on: "", how: "deleted" } }
  if (p.state === "bin") return { state: "removed", closed: { on: p.deletedAt ? localDay(p.deletedAt) : "", how: "binned" } }
  if (p.state !== "live") return { state: "removed", closed: { on: localDay(p.updatedAt), how: "review" } }
  const j = toJob(p)
  if (isLive(j)) return { state: "open", applyBy: applyBy(j) }
  if (p.closed) return { state: "expired", closed: { on: localDay(p.closedAt ?? p.updatedAt), how: "taken-down" } }
  // the deadline is the first day it no longer takes applications; a rolling one ages out ROLLING_DAYS after it was first seen
  if (j.deadline) return { state: "expired", closed: { on: j.deadline, how: "deadline" } }
  return { state: "expired", closed: { on: iso(addDays(parse(j.posted), ROLLING_DAYS + 1)), how: "rolling" } }
}

export async function listApplications(): Promise<{ students: StudentApplications[] }> {
  await requireStaff()
  const prisma = db()
  const apps = await prisma.application.findMany({
    orderBy: { appliedAt: "desc" },
    include: { user: { select: { id: true, name: true, email: true, status: true, role: true } } },
  })
  // where each role stands now; ones missing from this lookup have been deleted for good
  const postings = await prisma.posting.findMany({ where: { id: { in: [...new Set(apps.map((a) => a.postingId))] } } })
  const now = new Map(postings.map((p) => [p.id, standing(p)]))

  const byUser = new Map<string, StudentApplications>()
  for (const a of apps) {
    const row = byUser.get(a.userId) ?? { id: a.user.id, name: a.user.name, email: a.user.email, status: a.user.status, applications: [] }
    row.applications.push({
      postingId: a.postingId, title: a.title, company: a.company, location: a.location, url: a.url,
      deadline: a.deadline, appliedAt: a.appliedAt.getTime(), ...(now.get(a.postingId) ?? standing(undefined)),
    })
    byUser.set(a.userId, row)
  }
  return { students: [...byUser.values()] }
}

"use server"

/**
 * Staff view of who applied to what. Reads the Application table, which keeps its own copy of each
 * role, so roles that have since closed, been taken down or been deleted for good still show up.
 */
import { z } from "zod"
import { db } from "@/lib/server/db"
import { requireActive, requireStaff } from "@/lib/server/access"
import { toJob } from "@/lib/server/postings"
import { ROLLING_DAYS, addDays, applyBy, isLive, iso, parse } from "@/lib/data"
import type { Posting } from "@/lib/generated/prisma/client"
import type { AppliedRole, RoleInfo, StudentApplications } from "@/lib/types"

// a moment as a calendar day where the program is (UCSF), not in the server's UTC
const localDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" })

/**
 * Where a role stands now: live (and until when), or closed (and on which day). Closed covers every way a role
 * stops taking applications: its deadline passed, it was taken down or aged out, or it was moved off the board.
 */
function standing(p: Posting | undefined): Pick<AppliedRole, "state" | "applyBy" | "closedOn"> {
  if (!p) return { state: "closed", closedOn: "" }   // deleted for good: no date was kept
  if (p.state === "bin") return { state: "closed", closedOn: p.deletedAt ? localDay(p.deletedAt) : "" }
  if (p.state !== "live") return { state: "closed", closedOn: localDay(p.updatedAt) }
  const j = toJob(p)
  if (isLive(j)) return { state: "open", applyBy: applyBy(j) }
  if (p.closed) return { state: "closed", closedOn: localDay(p.closedAt ?? p.updatedAt) }
  // the deadline is the first day it no longer takes applications; a rolling one ages out ROLLING_DAYS after it was first seen
  if (j.deadline) return { state: "closed", closedOn: j.deadline }
  return { state: "closed", closedOn: iso(addDays(parse(j.posted), ROLLING_DAYS + 1)) }
}

export async function listApplications(): Promise<{ students: StudentApplications[] }> {
  await requireStaff()
  const prisma = db()
  const apps = await prisma.application.findMany({
    orderBy: { appliedAt: "asc" },   // earliest first: students list in the order they first applied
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

const textList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [])
const text = (v: unknown): string => (typeof v === "string" ? v : "")

/**
 * One role as it was posted, for staff to read after it has closed. While the posting still exists (closed
 * ones stay for good until staff delete them) that is the posting itself; once it's gone, the copy saved when
 * the first student applied. Titles and companies alone are all that's left of very old ones.
 */
/** `userId`: prefer that student's own saved copy (an admin viewing the board as her) */
export async function getApplicationRole(postingId: string, userId?: string): Promise<RoleInfo | null> {
  await requireStaff()
  const id = z.string().min(1).max(200).parse(postingId)
  const uid = userId === undefined ? undefined : z.string().min(1).max(200).parse(userId)
  return (uid && (await roleInfo(id, uid))) || roleInfo(id)
}

/**
 * A student's own view of a role they applied to that has left the board (closed and cleared, rejected after a
 * failed check, binned, or deleted for good): the posting if it still exists, else the copy saved when they applied.
 * Only roles they have an application for; nothing about anyone else's.
 */
export async function getMyAppliedRole(postingId: string): Promise<RoleInfo | null> {
  const v = await requireActive()
  const id = z.string().min(1).max(200).parse(postingId)
  const mine = await db().application.findUnique({ where: { userId_postingId: { userId: v.id, postingId: id } } })
  if (!mine) return null
  return roleInfo(id, v.id)
}

/** the posting if it still exists, else the newest saved copy (only `userId`'s own when given) */
async function roleInfo(id: string, userId?: string): Promise<RoleInfo | null> {
  const info = await roleText(id, userId)
  if (!info) return null
  const snap = await db().snapshot.findUnique({ where: { postingId: id }, select: { takenAt: true } })
  return snap ? { ...info, snapshotAt: snap.takenAt.getTime() } : info
}

async function roleText(id: string, userId?: string): Promise<RoleInfo | null> {
  const prisma = db()
  const p = await prisma.posting.findUnique({ where: { id } })
  if (p) {
    const j = toJob(p)
    return {
      postingId: id, title: j.title, company: j.company, location: j.location, locations: p.locations, url: j.url,
      deadline: j.deadline || "", posted: j.posted, term: j.term, mode: j.mode, pay: j.pay, reqId: j.reqId || "",
      summary: j.summary, resp: j.resp, quals: j.quals, source: "posting",
    }
  }
  const a = await prisma.application.findFirst({ where: { postingId: id, ...(userId ? { userId } : {}) }, orderBy: { appliedAt: "desc" } })
  if (!a) return null
  const d = (a.detail && typeof a.detail === "object" ? a.detail : {}) as Record<string, unknown>
  const has = !!(text(d.summary) || textList(d.resp).length || textList(d.quals).length)
  return {
    postingId: id, title: a.title, company: a.company, location: a.location, locations: textList(d.locations), url: a.url,
    deadline: a.deadline, posted: text(d.posted), term: text(d.term), mode: text(d.mode), pay: text(d.pay), reqId: text(d.reqId),
    summary: text(d.summary), resp: textList(d.resp), quals: textList(d.quals), source: has ? "saved copy" : "title only",
  }
}

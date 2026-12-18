"use client"

import { useEffect, useMemo, useState } from "react"
import { ChevronRight, Eye, Search } from "lucide-react"
import { toast } from "sonner"
import { Input } from "@/components/ui/input"
import { Panel } from "@/components/common"
import { Pager } from "@/components/Pager"
import { RoleViewDialog } from "@/components/RoleViewDialog"
import { Segmented } from "@/components/Segmented"
import { cn } from "@/lib/utils"
import { useApp } from "@/lib/state"
import { reloadIfStale } from "@/lib/stale"
import { listApplications } from "@/lib/application-actions"
import { coById, fmt, store } from "@/lib/data"
import type { AppliedPostingState, AppliedRole, StudentApplications } from "@/lib/types"

type Show = "all" | "closed"
type View = "student" | "role"
const VIEW_KEY = "applicationsView"
/** companies (or students) per page */
const PAGE_SIZE = 10
// a role is either live or closed, whatever the way it closed
const STATE_LABEL: Record<AppliedPostingState, string> = { open: "Live", closed: "Closed" }
const STATE_STYLE: Record<AppliedPostingState, string> = { open: "bg-good/15 text-good", closed: "bg-muted text-muted-foreground" }
const ORDER: AppliedPostingState[] = ["open", "closed"]

/** "Live" with "apply by Dec 14" (or "rolling"), or "Closed" with the day it closed. */
function Standing({ a, className }: { a: AppliedRole; className?: string }) {
  const when = a.state === "open" ? (a.applyBy ? `apply by ${fmt(a.applyBy)}` : "rolling") : a.closedOn ? fmt(a.closedOn) : ""
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-xs", className)}>
      <span className={cn("rounded px-1.5 py-px font-medium", STATE_STYLE[a.state])}>{STATE_LABEL[a.state]}</span>
      {when && <span className="tabular-nums text-muted-foreground">{when}</span>}
    </span>
  )
}
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`
// the year only when it isn't this year
const day = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(new Date(t).getFullYear() !== new Date().getFullYear() && { year: "numeric" }) })

/** A student's applications grouped under their company, companies A to Z, earliest application first within each. */
function byCompany(list: AppliedRole[]): [string, AppliedRole[]][] {
  const groups = new Map<string, AppliedRole[]>()
  for (const a of list) {
    const name = coById(a.company).name
    groups.set(name, [...(groups.get(name) || []), a])
  }
  return [...groups].sort(([x], [y]) => x.localeCompare(y)).map(([name, roles]) => [name, roles.sort((a, b) => a.appliedAt - b.appliedAt)])
}

export interface RoleGroup {
  /** the role as students last saw it (the newest application's copy), with where it stands now */
  role: AppliedRole
  applicants: { student: StudentApplications; appliedAt: number }[]
}

/** Applications turned around: companies A to Z, their roles A to Z, and under each role the students who applied, earliest first. */
export function byRole(students: StudentApplications[]): [string, RoleGroup[]][] {
  const roles = new Map<string, RoleGroup>()
  for (const s of students) {
    for (const a of s.applications) {
      const g = roles.get(a.postingId)
      if (!g) roles.set(a.postingId, { role: a, applicants: [{ student: s, appliedAt: a.appliedAt }] })
      else {
        g.applicants.push({ student: s, appliedAt: a.appliedAt })
        if (a.appliedAt > g.role.appliedAt) g.role = a
      }
    }
  }
  const who = (s: StudentApplications) => (s.name || s.email).toLowerCase()
  const companies = new Map<string, RoleGroup[]>()
  for (const g of roles.values()) {
    g.applicants.sort((x, y) => x.appliedAt - y.appliedAt || who(x.student).localeCompare(who(y.student)))
    const name = coById(g.role.company).name
    companies.set(name, [...(companies.get(name) || []), g])
  }
  return [...companies]
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([name, list]) => [name, list.sort((x, y) => x.role.title.localeCompare(y.role.title) || x.role.postingId.localeCompare(y.role.postingId))])
}

/** Live and Closed counts as two small pills (zero counts left out). */
function Counts({ roles }: { roles: AppliedRole[] }) {
  return (
    <span className="flex items-center gap-1.5" aria-label={ORDER.map((k) => `${roles.filter((r) => r.state === k).length} ${STATE_LABEL[k].toLowerCase()}`).join(", ")}>
      {ORDER.map((k) => {
        const n = roles.filter((r) => r.state === k).length
        return n > 0 && <span key={k} className={cn("rounded px-1.5 py-px text-xs font-medium tabular-nums", STATE_STYLE[k])} aria-hidden>{n} {STATE_LABEL[k].toLowerCase()}</span>
      })}
    </span>
  )
}

/** The role's title as a button: opens the posting as it was, so staff can read it even once it has closed. */
function RoleButton({ a, onOpen }: { a: AppliedRole; onOpen: (a: AppliedRole) => void }) {
  return (
    <button type="button" onClick={() => onOpen(a)} className="rounded text-left font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-haspopup="dialog">
      {a.title}
    </button>
  )
}

/**
 * Admin and Staff pages: which student applied to which role, as the students marked it on the job board.
 * Each application keeps its own copy of the role, so ones that have since closed or been deleted still show.
 */
export function Applications({ flash }: { flash?: boolean }) {
  const { mode, me, startViewAs } = useApp()
  const [students, setStudents] = useState<StudentApplications[] | null>(null)
  const [q, setQ] = useState("")
  const [show, setShow] = useState<Show>("all")
  const [view, setViewS] = useState<View>(() => (store.get<string>(VIEW_KEY, "student") === "role" ? "role" : "student"))
  const setView = (v: View) => { setViewS(v); store.set(VIEW_KEY, v) }
  const [page, setPage] = useState(1)
  const [viewing, setViewing] = useState<AppliedRole | null>(null)

  // back to the first page whenever what's listed changes (adjusted while rendering, not in an effect)
  const listKey = `${view}|${show}|${q}`
  const [pageFor, setPageFor] = useState(listKey)
  if (pageFor !== listKey) {
    setPageFor(listKey)
    setPage(1)
  }

  useEffect(() => {
    if (mode !== "cloud") return
    let off = false
    listApplications().then(
      (r) => { if (!off) setStudents(r.students) },
      (e) => {
        if (off || reloadIfStale(e)) return
        setStudents([])
        toast("Couldn't load the applications list.")
      }
    )
    return () => { off = true }
  }, [mode])

  // one box for "who applied to what": every word must appear in the student, the role or its company,
  // so "genentech toxicology" finds that role and "maya genentech" finds Maya's Genentech applications
  const rows = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const hit = (text: string) => words.every((w) => text.includes(w))
    return (students || [])
      .map((s) => {
        const who = [s.name || "", s.email].join(" ").toLowerCase()
        const apps = show === "closed" ? s.applications.filter((a) => a.state === "closed") : s.applications
        if (!words.length || hit(who)) return { ...s, applications: apps }
        return { ...s, applications: apps.filter((a) => hit([who, a.title, coById(a.company).name].join(" ").toLowerCase())) }
      })
      .filter((s) => s.applications.length > 0)
      // students in the order they first applied, earliest at the top
      .sort((x, y) => Math.min(...x.applications.map((a) => a.appliedAt)) - Math.min(...y.applications.map((a) => a.appliedAt)))
  }, [students, q, show])
  const matched = rows.reduce((n, s) => n + s.applications.length, 0)
  const roleGroups = useMemo(() => byRole(rows), [rows])

  if (mode !== "cloud") return null

  const total = (students || []).reduce((n, s) => n + s.applications.length, 0)
  const closed = (students || []).reduce((n, s) => n + s.applications.filter((a) => a.state === "closed").length, 0)
  const count = view === "role" ? roleGroups.length : rows.length
  const pages = Math.max(1, Math.ceil(count / PAGE_SIZE))
  const cur = Math.min(page, pages)
  const from = (cur - 1) * PAGE_SIZE

  return (
    <Panel
      id="admin-applications"
      flush
      className={cn("transition-shadow duration-500", flash && "ring-2 ring-primary")}
      title="Student applications"
      sub={students === null ? "Roles students marked as applied on the job board."
        : q.trim() ? `${matched} of ${total} application${total === 1 ? "" : "s"} match “${q.trim()}”, from ${rows.length} student${rows.length === 1 ? "" : "s"}.`
        : view === "role" ? `${total} application${total === 1 ? "" : "s"} to ${plural(roleGroups.reduce((n, [, g]) => n + g.length, 0), "role")} at ${plural(roleGroups.length, "company", "companies")}, kept after a role closes.`
        : `${total} application${total === 1 ? "" : "s"} from ${students.length} student${students.length === 1 ? "" : "s"}, kept after a role closes.`}
      right={
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" aria-label="Search by student, role or company" placeholder="Student, role or company" value={q} onChange={(e) => setQ(e.target.value)} className="h-9 w-56 pl-8" />
          </div>
          <Segmented label="Group by" value={view} onChange={setView} items={[["student", "By student"], ["role", "By role"]]} />
          <Segmented label="Show" value={show} onChange={setShow} items={[["all", `All (${total})`], ["closed", `Closed (${closed})`]]} />
        </div>
      }
    >
      {students === null ? (
        <p className="border-t px-5 py-8 text-center text-sm text-muted-foreground">Loading…</p>
      ) : rows.length && view === "role" ? (
        <>
          <ul>
            {roleGroups.slice(from, from + PAGE_SIZE).map(([company, groups]) => {
              const apps = groups.reduce((n, g) => n + g.applicants.length, 0)
              return (
                <li key={company} className="border-t">
                  <details className="group">
                    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 text-sm hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
                      <p className="min-w-0 flex-1 basis-[calc(100%-1.75rem)] truncate font-medium sm:basis-0">{company}</p>
                      <Counts roles={groups.map((g) => g.role)} />
                      <span className="ml-auto text-right text-xs tabular-nums text-muted-foreground sm:ml-0 sm:w-36">{plural(groups.length, "role")} · {plural(apps, "applicant")}</span>
                    </summary>
                    <ul className="bg-muted/30">
                      {groups.map(({ role: a, applicants }) => (
                        <li key={a.postingId} className="border-t py-2 pl-12 pr-5 text-sm">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <p className="flex min-w-0 flex-1 basis-full flex-wrap items-center gap-x-2 gap-y-0.5 sm:basis-0">
                              <RoleButton a={a} onOpen={setViewing} />
                              <Standing a={a} />
                            </p>
                            <span className="text-xs tabular-nums text-muted-foreground">{plural(applicants.length, "student")}</span>
                          </div>
                          <ul className="mt-1.5 border-l pl-3" aria-label={`Students who applied to ${a.title}, earliest first`}>
                            {applicants.map(({ student: s, appliedAt }) => (
                              <li key={s.id} className="flex flex-wrap items-baseline gap-x-2 py-0.5">
                                <span className="min-w-0 truncate">{s.name || s.email}</span>
                                {s.status === "blocked" && <span className="rounded border border-destructive/40 px-1.5 py-px text-xs text-destructive">Blocked</span>}
                                <span className="ml-auto text-xs tabular-nums text-muted-foreground">Applied {day(appliedAt)}</span>
                              </li>
                            ))}
                          </ul>
                        </li>
                      ))}
                    </ul>
                  </details>
                </li>
              )
            })}
          </ul>
          <Pager id="applications-pages" page={cur} pageSize={PAGE_SIZE} total={roleGroups.length} sizes={[PAGE_SIZE]} unit={roleGroups.length === 1 ? "company" : "companies"} onPage={setPage} onPageSize={() => {}} />
        </>
      ) : rows.length ? (
        <>
          <ul>
            {rows.slice(from, from + PAGE_SIZE).map((s) => (
              <li key={s.id} className="border-t">
                <details className="group" open={rows.length === 1 || !!q.trim()}>
                  <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 text-sm hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
                    <p className="min-w-0 flex-1 basis-[calc(100%-1.75rem)] truncate font-medium sm:basis-0">{s.name || s.email}</p>
                    {s.status === "blocked" && <span className="rounded border border-destructive/40 px-1.5 py-px text-xs text-destructive">Blocked</span>}
                    <Counts roles={s.applications} />
                    {me.role === "admin" && s.status === "active" && (
                      <button
                        type="button"
                        onClick={(e) => { e.preventDefault(); startViewAs(s.id) }}
                        className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-primary hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        aria-label={`View the job board as ${s.name || s.email}`}
                      >
                        <Eye className="size-3.5" aria-hidden /> View as
                      </button>
                    )}
                    <span className="w-28 text-right text-xs tabular-nums text-muted-foreground">first {day(Math.min(...s.applications.map((a) => a.appliedAt)))}</span>
                  </summary>
                  <div className="bg-muted/30 pb-2">
                    {byCompany(s.applications).map(([company, roles]) => (
                      <section key={company} aria-label={`${company}, ${roles.length} applied`}>
                        <h4 className="border-t pb-0.5 pl-12 pr-5 pt-2.5 text-xs font-semibold text-muted-foreground">{company}</h4>
                        <ul>
                          {roles.map((a) => (
                            <li key={a.postingId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 pl-12 pr-5 text-sm">
                              <div className="min-w-0 flex-1 basis-full sm:basis-0 sm:truncate"><RoleButton a={a} onOpen={setViewing} /></div>
                              <span className="text-xs tabular-nums text-muted-foreground">Applied {day(a.appliedAt)}</span>
                              <Standing a={a} className="sm:w-44" />
                            </li>
                          ))}
                        </ul>
                      </section>
                    ))}
                  </div>
                </details>
              </li>
            ))}
          </ul>
          <Pager id="applications-pages" page={cur} pageSize={PAGE_SIZE} total={rows.length} sizes={[PAGE_SIZE]} unit={rows.length === 1 ? "student" : "students"} onPage={setPage} onPageSize={() => {}} />
        </>
      ) : (
        <p className="border-t px-5 py-8 text-center text-sm text-muted-foreground">
          {total === 0 ? "No student has marked a role as applied yet." : `No application matches “${q.trim()}”${show === "closed" ? " among closed roles" : ""}. Try a student, a role title or a company.`}
        </p>
      )}
      <RoleViewDialog role={viewing} onClose={() => setViewing(null)} />
    </Panel>
  )
}

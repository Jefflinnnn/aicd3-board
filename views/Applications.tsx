"use client"

import { useEffect, useMemo, useState } from "react"
import { ChevronRight, Copy, ExternalLink, Search } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Panel } from "@/components/common"
import { Segmented } from "@/components/Segmented"
import { cn } from "@/lib/utils"
import { useApp } from "@/lib/state"
import { reloadIfStale } from "@/lib/stale"
import { listApplications } from "@/lib/application-actions"
import { coById, fmt, store } from "@/lib/data"
import type { AppliedPostingState, AppliedRole, ClosedHow, StudentApplications } from "@/lib/types"

type Show = "all" | "closed"
type View = "student" | "role"
const VIEW_KEY = "applicationsView"
const STATE_LABEL: Record<AppliedPostingState, string> = { open: "Live", expired: "Closed", removed: "Removed" }
const STATE_STYLE: Record<AppliedPostingState, string> = {
  open: "bg-good/15 text-good",
  expired: "bg-muted text-muted-foreground",
  removed: "border border-dashed text-muted-foreground",
}
const STATE_HINT: Record<AppliedPostingState, string> = {
  open: "Still open on the board",
  expired: "Past its deadline",
  removed: "Taken off the board (filled, removed or deleted)",
}
const ORDER: AppliedPostingState[] = ["open", "expired", "removed"]
const CLOSED: Record<ClosedHow, { label: string; hint: string }> = {
  deadline: { label: "Closed", hint: "Its deadline passed" },
  rolling: { label: "Closed", hint: "A rolling posting, off the board 90 days after it was first seen" },
  "taken-down": { label: "Taken down", hint: "Gone from the company's site, or taken down by staff" },
  binned: { label: "Removed", hint: "Moved to the bin by staff" },
  review: { label: "In review", hint: "Pulled off the board for a staff check" },
  deleted: { label: "Deleted", hint: "Deleted for good; its closing date wasn't kept" },
}

/** "Live", "apply by Dec 14" / "Closed", "Dec 1": the role's standing now, for the pill, the text beside it and Copy. */
function standing(a: AppliedRole): { pill: string; when: string; hint: string } {
  if (a.state === "open") return { pill: "Live", when: a.applyBy ? `apply by ${fmt(a.applyBy)}` : "rolling", hint: STATE_HINT.open }
  const how = a.closed?.how ?? (a.state === "expired" ? "deadline" : "deleted")
  const on = a.closed?.on || ""
  return { pill: CLOSED[how].label, when: on ? (how === "review" ? `since ${fmt(on)}` : fmt(on)) : "", hint: CLOSED[how].hint }
}

/** The pill and its date, next to a role. */
function Standing({ a, className }: { a: AppliedRole; className?: string }) {
  const st = standing(a)
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-xs", className)} title={st.hint}>
      <span className={cn("rounded px-1.5 py-px font-medium", STATE_STYLE[a.state])}>{st.pill}</span>
      {st.when && <span className="tabular-nums text-muted-foreground">{st.when}</span>}
    </span>
  )
}
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`
// the year only when it isn't this year
const day = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(new Date(t).getFullYear() !== new Date().getFullYear() && { year: "numeric" }) })

/** A student's applications grouped under their company, companies A to Z, newest application first within each. */
function byCompany(list: AppliedRole[]): [string, AppliedRole[]][] {
  const groups = new Map<string, AppliedRole[]>()
  for (const a of list) {
    const name = coById(a.company).name
    groups.set(name, [...(groups.get(name) || []), a])
  }
  return [...groups].sort(([x], [y]) => x.localeCompare(y)).map(([name, roles]) => [name, roles.sort((a, b) => b.appliedAt - a.appliedAt)])
}

export interface RoleGroup {
  /** the role as students last saw it (the newest application's copy), with where it stands now */
  role: AppliedRole
  applicants: { student: StudentApplications; appliedAt: number }[]
}

/** Applications turned around: companies A to Z, their roles A to Z, and under each role the students who applied, A to Z. */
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
    g.applicants.sort((x, y) => who(x.student).localeCompare(who(y.student)))
    const name = coById(g.role.company).name
    companies.set(name, [...(companies.get(name) || []), g])
  }
  return [...companies]
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([name, list]) => [name, list.sort((x, y) => x.role.title.localeCompare(y.role.title) || x.role.postingId.localeCompare(y.role.postingId))])
}

const ymd = (t: number) => new Date(t).toISOString().slice(0, 10)
const STUDENT_COLUMNS = ["Student", "Email", "Company", "Role", "Location", "Status", "Closed or apply by", "Applied", "Deadline", "Link"]
const ROLE_COLUMNS = ["Company", "Role", "Status", "Closed or apply by", "Student", "Email", "Applied", "Location", "Deadline", "Link"]
const statusCells = (a: AppliedRole) => {
  const st = standing(a)
  return [st.pill, a.state === "open" ? (a.applyBy ? `apply by ${a.applyBy}` : "rolling") : a.closed?.on || ""]
}

/** One row per application, in the order the view shows them: what Copy puts on the clipboard (header row first). */
export function applicationRows(students: StudentApplications[], view: View = "student"): string[][] {
  if (view === "role") {
    return [ROLE_COLUMNS, ...byRole(students).flatMap(([company, groups]) =>
      groups.flatMap(({ role: a, applicants }) =>
        applicants.map(({ student: s, appliedAt }) => [
          company, a.title, ...statusCells(a), s.name || "", s.email, ymd(appliedAt), a.location, a.deadline || "Rolling", a.url,
        ]),
      ),
    )]
  }
  return [STUDENT_COLUMNS, ...students.flatMap((s) =>
    byCompany([...s.applications]).flatMap(([company, roles]) =>
      roles.map((a) => [
        s.name || "", s.email, company, a.title, a.location, ...statusCells(a), ymd(a.appliedAt), a.deadline || "Rolling", a.url,
      ]),
    ),
  )]
}

/**
 * Copies a table two ways at once: tab-separated text (pastes into Sheets or Excel as columns) and an HTML table
 * (pastes into an email or a doc as a table). Falls back to the text alone where the browser can't do both.
 */
const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

async function copyTable([head, ...rows]: string[][]): Promise<void> {
  const clean = (v: string) => v.replace(/[\t\r\n]+/g, " ").trim()
  const text = [head, ...rows].map((r) => r.map(clean).join("\t")).join("\n")
  const html = `<table><thead><tr>${head.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((v, i) => `<td>${i === r.length - 1 && v ? `<a href="${esc(v)}">${esc(v)}</a>` : esc(v)}</td>`).join("")}</tr>`)
    .join("")}</tbody></table>`
  await copyBoth(text, html)
}

/**
 * One role's applicants as a list: a heading line (role, company, where it stands) and one student per line.
 * Plain text pastes anywhere; the HTML version pastes into an email or a doc as a bulleted list.
 */
export function roleList(company: string, { role: a, applicants }: RoleGroup): { text: string; html: string } {
  const st = standing(a)
  const head = `${a.title}, ${company} (${[st.pill, st.when].filter(Boolean).join(", ")})`
  const line = (s: StudentApplications, appliedAt: number) => `${s.name ? `${s.name} (${s.email})` : s.email}, applied ${day(appliedAt)}`
  const text = [head, ...applicants.map(({ student, appliedAt }) => `- ${line(student, appliedAt)}`)].join("\n")
  const html = `<p><strong>${esc(a.title)}</strong>, ${esc(company)} (${esc([st.pill, st.when].filter(Boolean).join(", "))})</p><ul>${applicants
    .map(({ student, appliedAt }) => `<li>${esc(line(student, appliedAt))}</li>`).join("")}</ul>`
  return { text, html }
}

async function copyBoth(text: string, html: string): Promise<void> {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      })])
      return
    } catch { /* some browsers refuse HTML: fall through to plain text */ }
  }
  await navigator.clipboard.writeText(text)
}

/**
 * Admin page: which student applied to which role, as the students marked it on the job board.
 * Each application keeps its own copy of the role, so ones that have since expired or been deleted still show.
 */
export function Applications({ flash }: { flash?: boolean }) {
  const { mode } = useApp()
  const [students, setStudents] = useState<StudentApplications[] | null>(null)
  const [q, setQ] = useState("")
  const [show, setShow] = useState<Show>("all")
  const [view, setViewS] = useState<View>(() => (store.get<string>(VIEW_KEY, "student") === "role" ? "role" : "student"))
  const setView = (v: View) => { setViewS(v); store.set(VIEW_KEY, v) }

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

  // one box for "who applied to what": every word must appear in the student, the role, its company or location,
  // so "genentech toxicology" finds that role and "maya genentech" finds Maya's Genentech applications
  const rows = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const hit = (text: string) => words.every((w) => text.includes(w))
    return (students || [])
      .map((s) => {
        const who = [s.name || "", s.email].join(" ").toLowerCase()
        const apps = show === "closed" ? s.applications.filter((a) => a.state !== "open") : s.applications
        if (!words.length || hit(who)) return { ...s, applications: apps }
        return { ...s, applications: apps.filter((a) => hit([who, a.title, coById(a.company).name, a.location].join(" ").toLowerCase())) }
      })
      .filter((s) => s.applications.length > 0)
  }, [students, q, show])
  const matched = rows.reduce((n, s) => n + s.applications.length, 0)
  const roleGroups = useMemo(() => byRole(rows), [rows])

  if (mode !== "cloud") return null

  const total = (students || []).reduce((n, s) => n + s.applications.length, 0)
  const closed = (students || []).reduce((n, s) => n + s.applications.filter((a) => a.state !== "open").length, 0)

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
          <Button
            variant="outline"
            size="sm"
            className="h-9"
            disabled={!rows.length}
            title="Copy as a table: paste into Sheets, Excel, an email or a doc"
            onClick={() => {
              const table = applicationRows(rows, view)
              const n = table.length - 1
              copyTable(table).then(
                () => toast(`Copied ${n} application${n === 1 ? "" : "s"}`, { description: "Paste into Sheets, Excel, an email or a doc." }),
                () => toast("Couldn't copy.", { description: "Your browser blocked the clipboard; try again from this tab." }),
              )
            }}
          >
            <Copy className="size-3.5" /> Copy{q.trim() || show !== "all" ? " shown" : " all"}
          </Button>
        </div>
      }
    >
      {students === null ? (
        <p className="border-t px-5 py-8 text-center text-sm text-muted-foreground">Loading…</p>
      ) : rows.length && view === "role" ? (
        <ul>
          {roleGroups.map(([company, groups]) => {
            const apps = groups.reduce((n, g) => n + g.applicants.length, 0)
            return (
              <li key={company} className="border-t">
                <details className="group" open>
                  <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 text-sm hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
                    <p className="min-w-0 flex-1 basis-[calc(100%-1.75rem)] truncate font-medium sm:basis-0">{company}</p>
                    <span className="flex items-center gap-1.5" aria-label={ORDER.map((k) => `${groups.filter((g) => g.role.state === k).length} ${STATE_LABEL[k].toLowerCase()}`).join(", ")}>
                      {ORDER.map((k) => {
                        const n = groups.filter((g) => g.role.state === k).length
                        return n > 0 && <span key={k} className={cn("rounded px-1.5 py-px text-xs font-medium tabular-nums", STATE_STYLE[k])} aria-hidden>{n} {STATE_LABEL[k].toLowerCase()}</span>
                      })}
                    </span>
                    <span className="ml-auto text-right text-xs tabular-nums text-muted-foreground sm:ml-0 sm:w-36">{plural(groups.length, "role")} · {plural(apps, "applicant")}</span>
                  </summary>
                  <ul className="bg-muted/30">
                    {groups.map(({ role: a, applicants }) => (
                      <li key={a.postingId} className="border-t py-2 pl-12 pr-5 text-sm">
                        <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                          <div className="min-w-0 flex-1 basis-full sm:basis-0">
                            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span className="font-medium">{a.title}</span>
                              <Standing a={a} />
                            </p>
                            {a.location && <p className="truncate text-xs text-muted-foreground">{a.location}</p>}
                          </div>
                          <span className="pt-0.5 text-xs tabular-nums text-muted-foreground">{plural(applicants.length, "student")}</span>
                          <button
                            type="button"
                            className="pt-0.5 text-muted-foreground hover:text-foreground focus-visible:text-foreground focus-visible:outline-none"
                            title="Copy these students as a list"
                            aria-label={`Copy the students who applied to ${a.title} at ${company} as a list`}
                            onClick={() => {
                              const { text, html } = roleList(company, { role: a, applicants })
                              copyBoth(text, html).then(
                                () => toast(`Copied ${plural(applicants.length, "student")}`, { description: a.title }),
                                () => toast("Couldn't copy.", { description: "Your browser blocked the clipboard; try again from this tab." }),
                              )
                            }}
                          >
                            <Copy className="size-3.5" />
                          </button>
                          {a.url && (
                            <a href={a.url} target="_blank" rel="noopener noreferrer" className="pt-0.5 text-muted-foreground hover:text-foreground" aria-label={`Open ${a.title} at ${company} (new tab)`}>
                              <ExternalLink className="size-3.5" />
                            </a>
                          )}
                        </div>
                        <ul className="mt-1.5 border-l pl-3" aria-label={`Students who applied to ${a.title}`}>
                          {applicants.map(({ student: s, appliedAt }) => (
                            <li key={s.id} className="flex flex-wrap items-baseline gap-x-2 py-0.5">
                              <span className="min-w-0 truncate">{s.name || s.email}</span>
                              {s.name && <span className="min-w-0 truncate text-xs text-muted-foreground">{s.email}</span>}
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
      ) : rows.length ? (
        <ul>
          {rows.map((s) => (
            <li key={s.id} className="border-t">
              <details className="group" open={rows.length === 1 || !!q.trim()}>
                <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 text-sm hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
                  <div className="min-w-0 flex-1 basis-[calc(100%-1.75rem)] sm:basis-0">
                    <p className="truncate font-medium">{s.name || s.email}</p>
                    {s.name && <p className="truncate text-xs text-muted-foreground">{s.email}</p>}
                  </div>
                  {s.status === "blocked" && <span className="rounded border border-destructive/40 px-1.5 py-px text-xs text-destructive">Blocked</span>}
                  <span className="flex items-center gap-1.5" aria-label={ORDER.map((k) => `${s.applications.filter((a) => a.state === k).length} ${STATE_LABEL[k].toLowerCase()}`).join(", ")}>
                    {ORDER.map((k) => {
                      const n = s.applications.filter((a) => a.state === k).length
                      return n > 0 && <span key={k} className={cn("rounded px-1.5 py-px text-xs font-medium tabular-nums", STATE_STYLE[k])} aria-hidden>{n} {STATE_LABEL[k].toLowerCase()}</span>
                    })}
                  </span>
                  <span className="w-28 text-right text-xs tabular-nums text-muted-foreground">last {day(Math.max(...s.applications.map((a) => a.appliedAt)))}</span>
                </summary>
                <div className="bg-muted/30 pb-2">
                  {byCompany(s.applications).map(([company, roles]) => (
                    <section key={company} aria-label={`${company}, ${roles.length} applied`}>
                      <h4 className="border-t pb-0.5 pl-12 pr-5 pt-2.5 text-xs font-semibold text-muted-foreground">{company}</h4>
                      <ul>
                        {roles.map((a) => (
                          <li key={a.postingId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 pl-12 pr-5 text-sm">
                            <div className="min-w-0 flex-1 basis-full sm:basis-0">
                              <p className="font-medium sm:truncate">{a.title}</p>
                              <p className="truncate text-xs text-muted-foreground">
                                {a.location}{a.location && a.deadline ? " · " : ""}{a.deadline ? `deadline ${fmt(a.deadline)}` : ""}
                              </p>
                            </div>
                            <span className="text-xs tabular-nums text-muted-foreground">Applied {day(a.appliedAt)}</span>
                            <Standing a={a} className="sm:w-44" />
                            {a.url && (
                              <a href={a.url} target="_blank" rel="noopener noreferrer" className="text-muted-foreground hover:text-foreground" aria-label={`Open ${a.title} at ${company} (new tab)`}>
                                <ExternalLink className="size-3.5" />
                              </a>
                            )}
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
      ) : (
        <p className="border-t px-5 py-8 text-center text-sm text-muted-foreground">
          {total === 0 ? "No student has marked a role as applied yet." : `No application matches “${q.trim()}”${show === "closed" ? " among closed roles" : ""}. Try a student, a role title or a company.`}
        </p>
      )}
    </Panel>
  )
}

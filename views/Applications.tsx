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
import { coById, fmt } from "@/lib/data"
import type { AppliedPostingState, AppliedRole, StudentApplications } from "@/lib/types"

type Show = "all" | "closed"
const STATE_LABEL: Record<AppliedPostingState, string> = { open: "Open", expired: "Expired", removed: "Removed" }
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

const COLUMNS = ["Student", "Email", "Company", "Role", "Location", "Status", "Applied", "Deadline", "Link"]

/** One row per application, student by student, companies A to Z: what Copy puts on the clipboard. */
export function applicationRows(students: StudentApplications[]): string[][] {
  return students.flatMap((s) =>
    byCompany([...s.applications]).flatMap(([company, roles]) =>
      roles.map((a) => [
        s.name || "", s.email, company, a.title, a.location, STATE_LABEL[a.state],
        new Date(a.appliedAt).toISOString().slice(0, 10), a.deadline || "Rolling", a.url,
      ]),
    ),
  )
}

/**
 * Copies a table two ways at once: tab-separated text (pastes into Sheets or Excel as columns) and an HTML table
 * (pastes into an email or a doc as a table). Falls back to the text alone where the browser can't do both.
 */
async function copyTable(rows: string[][]): Promise<void> {
  const clean = (v: string) => v.replace(/[\t\r\n]+/g, " ").trim()
  const text = [COLUMNS, ...rows].map((r) => r.map(clean).join("\t")).join("\n")
  const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  const html = `<table><thead><tr>${COLUMNS.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((v, i) => `<td>${i === r.length - 1 && v ? `<a href="${esc(v)}">${esc(v)}</a>` : esc(v)}</td>`).join("")}</tr>`)
    .join("")}</tbody></table>`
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
        : `${total} application${total === 1 ? "" : "s"} from ${students.length} student${students.length === 1 ? "" : "s"}, kept after a role closes.`}
      right={
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" aria-label="Search by student, role or company" placeholder="Student, role or company" value={q} onChange={(e) => setQ(e.target.value)} className="h-9 w-56 pl-8" />
          </div>
          <Segmented label="Show" value={show} onChange={setShow} items={[["all", `All (${total})`], ["closed", `Closed (${closed})`]]} />
          <Button
            variant="outline"
            size="sm"
            className="h-9"
            disabled={!rows.length}
            title="Copy as a table: paste into Sheets, Excel, an email or a doc"
            onClick={() => {
              const table = applicationRows(rows)
              copyTable(table).then(
                () => toast(`Copied ${table.length} application${table.length === 1 ? "" : "s"}`, { description: "Paste into Sheets, Excel, an email or a doc." }),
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
                            <span className={cn("w-[4.5rem] rounded px-1.5 py-px text-center text-xs font-medium", STATE_STYLE[a.state])} title={STATE_HINT[a.state]}>{STATE_LABEL[a.state]}</span>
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

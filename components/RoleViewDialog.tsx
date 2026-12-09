"use client"

import { useEffect, useState } from "react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { getApplicationRole, getMyAppliedRole } from "@/lib/application-actions"
import { coById, fmt } from "@/lib/data"
import { reloadIfStale } from "@/lib/stale"
import { useApp } from "@/lib/state"
import { cn } from "@/lib/utils"
import { FileText } from "lucide-react"
import type { AppliedRole, RoleInfo } from "@/lib/types"

const SOURCE_NOTE: Record<RoleInfo["source"], string> = {
  posting: "This is the posting as it is stored now.",
  "saved copy": "The posting is no longer on the board. This is the copy saved when a student applied.",
  "title only": "The posting is gone and its text wasn't saved. Only the title, company and location were kept.",
}

const STUDENT_NOTE: Record<RoleInfo["source"], string> = {
  posting: "This role is no longer on the job board. This is the posting as it was last listed.",
  "saved copy": "This role is no longer on the job board. This is the copy saved when you applied.",
  "title only": "This role was removed before its description was saved. Only the title, company and location were kept.",
}

/**
 * Staff's read-only view of a role a student applied to: the posting as it was, even after it closed or came
 * down. Same layout as the board's role view, without the student's tools (save, notes, apply).
 */
export function RoleViewDialog({ role, onClose, forStudent = false }: { role: AppliedRole | null; onClose: () => void; forStudent?: boolean }) {
  const [res, setRes] = useState<{ id: string; info: RoleInfo | null; failed?: boolean } | null>(null)
  const id = role?.postingId
  // an admin viewing the board as a student reads it with staff access, from her saved copy
  const asStudent = useApp().viewingAs?.id

  useEffect(() => {
    if (!id) return
    let off = false
    ;(forStudent && !asStudent ? getMyAppliedRole(id) : getApplicationRole(id, asStudent)).then(
      (info) => { if (!off) setRes({ id, info }) },
      (e) => { if (!off && !reloadIfStale(e)) setRes({ id, info: null, failed: true }) },
    )
    return () => { off = true }
  }, [id, forStudent, asStudent])

  const info = res && res.id === id ? res.info : null
  const loading = !!id && !(res && res.id === id)
  const company = coById(info?.company || role?.company || "").name
  const open = role?.state === "open"
  const long = { month: "long", day: "numeric", year: "numeric" } as const
  const standing = !role ? "" : open ? (role.applyBy ? `Live, apply by ${fmt(role.applyBy, long)}` : "Live, rolling") : role.closedOn ? `Closed ${fmt(role.closedOn, long)}` : "Closed"
  const facts: [string, string][] = info
    ? ([
        ["Term", info.term], ["Work mode", info.mode], ["Pay", info.pay || ""], ["Job ID", info.reqId],
        ["First seen", info.posted ? fmt(info.posted, long) : ""],
        ["Deadline", info.deadline ? fmt(info.deadline, long) : "Rolling"],
      ] as [string, string][]).filter(([, v]) => v)
    : []
  const sites = info ? (info.locations.length ? info.locations : info.location ? [info.location] : []) : []

  return (
    <Dialog open={!!role} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-2xl gap-0 overflow-y-auto p-0">
        <DialogHeader className="border-b px-6 pb-4 pt-6 text-left">
          <div className="mb-1 text-xs font-semibold uppercase tracking-[0.08em] text-primary">{company}</div>
          <DialogTitle className="font-display text-2xl leading-tight">{role?.title}</DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cn("rounded px-1.5 py-px text-xs font-medium", open ? "bg-good/15 text-good" : "bg-muted text-muted-foreground")}>{forStudent ? "No longer listed" : open ? "Live" : "Closed"}</span>
            <span>{forStudent ? (role ? `You applied ${new Date(role.appliedAt).toLocaleDateString("en-US", long)}` : "") : standing.replace(/^(Live|Closed),? ?/, "")}</span>
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-5 px-6 py-5">
          {loading ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Loading the posting…</p>
          ) : !info ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{res?.failed ? "Couldn't load this posting. Try again." : "This posting is no longer available."}</p>
          ) : (
            <>
              {sites.length > 0 && (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg bg-muted px-4 py-3 sm:grid-cols-3">
                  <div className="col-span-full min-w-0">
                    <dt className="text-[0.7rem] font-semibold uppercase tracking-[0.07em] text-muted-foreground">{sites.length > 1 ? "Locations" : "Location"}</dt>
                    <dd className="text-sm">{sites.join("; ")}</dd>
                  </div>
                  {facts.map(([k, v]) => (
                    <div key={k} className="min-w-0">
                      <dt className="text-[0.7rem] font-semibold uppercase tracking-[0.07em] text-muted-foreground">{k}</dt>
                      <dd className={cn("text-sm", k === "Job ID" && "font-mono text-[0.92em]")}>{v}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {info.summary && (
                <section>
                  <h3 className="mb-1.5 text-[0.72rem] font-semibold uppercase tracking-[0.08em] text-muted-foreground">About the role</h3>
                  <p className="max-w-[65ch] text-[0.95rem] leading-relaxed">{info.summary}</p>
                </section>
              )}
              {info.resp.length > 0 && (
                <section>
                  <h3 className="mb-1.5 text-[0.72rem] font-semibold uppercase tracking-[0.08em] text-muted-foreground">Responsibilities</h3>
                  <ul className="flex max-w-[65ch] list-disc flex-col gap-1 pl-5 text-[0.95rem]">{info.resp.map((r) => <li key={r}>{r}</li>)}</ul>
                </section>
              )}
              {info.quals.length > 0 && (
                <section>
                  <h3 className="mb-1.5 text-[0.72rem] font-semibold uppercase tracking-[0.08em] text-muted-foreground">Qualifications</h3>
                  <ul className="flex max-w-[65ch] list-disc flex-col gap-1 pl-5 text-[0.95rem]">{info.quals.map((r) => <li key={r}>{r}</li>)}</ul>
                </section>
              )}
              {info.snapshotAt && (
                <a
                  href={`/api/snapshots/${encodeURIComponent(info.postingId)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex w-fit items-center gap-2 rounded-md border bg-card px-3 py-2 text-sm font-medium text-primary hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <FileText className="size-4" aria-hidden />
                  Original posting (PDF, saved {new Date(info.snapshotAt).toLocaleDateString("en-US", long)})
                </a>
              )}
              <p className="text-xs text-muted-foreground">{forStudent ? STUDENT_NOTE[info.source] : SOURCE_NOTE[info.source]}</p>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

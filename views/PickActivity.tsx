"use client"

import { useState } from "react"
import { Check, ChevronRight, Star } from "lucide-react"
import { Panel } from "@/components/common"
import { cn } from "@/lib/utils"
import { useApp } from "@/lib/state"
import { useNow } from "@/lib/useNow"
import { applyBy, coById, fmt, isLive } from "@/lib/data"
import { PICK_ACTIONS, lastActive, pickActivity, type PickAction } from "@/lib/picks"
const day = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" })
const ago = (t: number, now: number) => {
  const m = Math.round((now - t) / 6e4)
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
}

/**
 * PREVIEW (demo only): for each role staff highlighted, how students responded and who: opened the details,
 * went to the company's posting, saved it, marked it applied. Shown on the Admin page in the demo.
 */
export function PickActivityPanel() {
  const { mode, jobs, saved, applied, openJob } = useApp()
  const [openId, setOpenId] = useState<string | null>(null)
  const now = useNow(60_000)
  if (mode !== "preview") return null
  const picks = jobs.filter((j) => j.pick).sort((a, b) => (b.pick!.at - a.pick!.at))
  if (!picks.length) return null
  const rows = picks.map((j) => ({ job: j, people: pickActivity(j, { saved, applied }) }))
  const week = new Set(rows.flatMap((r) => r.people.filter((p) => now - lastActive(p) < 7 * 864e5).map((p) => p.who)))

  return (
    <Panel
      id="admin-picks"
      flush
      title="Highlighted roles"
      right={<span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary"><Star className="size-3 fill-primary" aria-hidden /> Preview</span>}
      sub={`${picks.length} role${picks.length === 1 ? "" : "s"} recommended to AICD3 students · ${week.size} student${week.size === 1 ? "" : "s"} active with them this week. Preview: made-up students.`}
    >
      <ul>
        {rows.map(({ job: j, people }) => {
          const count = (a: PickAction) => people.filter((p) => p.at[a]).length
          const expanded = openId === j.id
          return (
            <li key={j.id} className="border-t">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                <button type="button" onClick={() => setOpenId(expanded ? null : j.id)} aria-expanded={expanded}
                  className="flex min-w-0 flex-1 basis-full items-start gap-2 text-left sm:basis-0">
                  <ChevronRight className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-90")} aria-hidden />
                  <span className="min-w-0">
                    <span className="block font-medium">{j.title}</span>
                    <span className="block text-xs text-muted-foreground">
                      {coById(j.company).name} · highlighted {day(j.pick!.at)} · {isLive(j) ? (j.deadline ? `apply by ${fmt(applyBy(j))}` : "rolling") : "closed"}
                    </span>
                  </span>
                </button>
                <dl className="flex flex-wrap gap-x-4 gap-y-1">
                  {PICK_ACTIONS.map(([a, label]) => (
                    <div key={a} className="flex items-baseline gap-1.5">
                      <dt className="text-xs text-muted-foreground">{label}</dt>
                      <dd className={cn("font-display text-lg font-semibold tabular-nums", a === "applied" && count(a) > 0 && "text-good")}>{count(a)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
              {expanded && (
                <div className="border-t bg-muted/30 px-5 py-3 duration-200 animate-in fade-in">
                  {people.length ? (
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="text-left text-xs text-muted-foreground">
                          <th className="py-1 font-normal">Student</th>
                          {PICK_ACTIONS.map(([a, label]) => <th key={a} className="px-2 text-center font-normal">{label}</th>)}
                          <th className="text-right font-normal">Last active</th>
                        </tr>
                      </thead>
                      <tbody>
                        {people.map((p) => (
                          <tr key={p.who} className={cn("border-t", p.you && "font-medium")}>
                            <td className="py-1.5">{p.who}</td>
                            {PICK_ACTIONS.map(([a]) => (
                              <td key={a} className="px-2 text-center">
                                {p.at[a] ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title={new Date(p.at[a]!).toLocaleString()}><Check className={cn("size-3.5", a === "applied" ? "text-good" : "text-foreground")} aria-label="yes" />{day(p.at[a]!)}</span> : <span className="text-muted-foreground/50" aria-label="no">–</span>}
                              </td>
                            ))}
                            <td className="text-right text-xs tabular-nums text-muted-foreground">{ago(lastActive(p), now)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <p className="text-sm text-muted-foreground">No student has opened it yet.</p>
                  )}
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    {j.pick!.note && <span>Reason shown to students: “{j.pick!.note}”</span>}
                    <button type="button" className="text-primary hover:underline" onClick={() => openJob(j.id)}>See it as students do</button>
                  </div>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

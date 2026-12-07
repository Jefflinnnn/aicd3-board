"use client"

import { ShieldCheck } from "lucide-react"
import { PageHead } from "@/components/common"
import { useApp } from "@/lib/state"
import { Applications } from "@/views/Applications"
import { Refresh } from "@/views/Refresh"
import { ReviewQueue } from "@/views/ReviewQueue"

/**
 * The Staff page: the part of Admin that program staff work from. They can see how the job data refresh is
 * doing (they can't start, stop or schedule it), work the review queue, and see which students applied where.
 * Postings, people, requests, reports and the bin stay on the Admin page, which only admins have.
 */
export default function Staff() {
  const { me, mode } = useApp()
  if (!me.canEdit)
    return (
      <div className="mx-auto mt-[8vh] flex max-w-md flex-col gap-3 rounded-lg border bg-card p-6">
        <span className="grid size-10 place-items-center rounded-lg bg-muted"><ShieldCheck className="size-5" /></span>
        <h1 className="font-display text-xl font-semibold">Program staff only</h1>
        <p className="text-sm text-muted-foreground">The Staff page is for program employees. If you work on the program and need access, contact the program lead.</p>
      </div>
    )
  return (
    <div className="flex flex-col gap-5">
      <PageHead
        title="Staff"
        sub={mode === "cloud" ? "Where the job data stands, what needs a review, and which students applied to what." : "Staff tools: the review queue and student applications."}
      />
      <Refresh readOnly />
      <ReviewQueue flash={false} />
      <Applications />
    </div>
  )
}

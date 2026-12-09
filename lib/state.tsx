"use client"

import { createContext, useContext } from "react"
import type { Backend } from "./backend"
import type { Job } from "./data"

export type ThemePref = "system" | "light" | "dark"
export type SortKey = "title" | "company" | "location" | "deadline" | "posted"
export interface SortSpec { key: SortKey; dir: 1 | -1 }
export const SORT_PRESETS: { id: string; label: string; sort: SortSpec }[] = [
  { id: "deadline-asc", label: "Soonest deadline", sort: { key: "deadline", dir: 1 } },
  { id: "deadline-desc", label: "Latest deadline", sort: { key: "deadline", dir: -1 } },
  { id: "posted-desc", label: "Newest first seen", sort: { key: "posted", dir: -1 } },
  { id: "posted-asc", label: "Oldest first seen", sort: { key: "posted", dir: 1 } },
  { id: "company-asc", label: "Company A to Z", sort: { key: "company", dir: 1 } },
  { id: "title-asc", label: "Title A to Z", sort: { key: "title", dir: 1 } },
]
export interface Settings {
  theme: ThemePref
  sidebarCollapsed: boolean
  compact: boolean
  /** the animated colour backdrop behind each page */
  backdrop: boolean
  soonDays: number
  sort: string // a SORT_PRESETS id
  home: string // "" = no preference
  /** the job board starts on (and Reset returns to) DEFAULT_FILTERS; off: every role */
  defaultView: boolean
}
export const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  sidebarCollapsed: false,
  compact: true,
  backdrop: true,
  soonDays: 14,
  sort: "deadline-asc",
  home: "San Francisco, CA",
  defaultView: true,
}

export type StatusFilter = "live" | "expired" | "all"
export type DeadlineFilter = "" | "week" | "14" | "30" | "rolling"
/** posted (first seen) within this many days */
export type PostedFilter = "" | "3" | "7" | "14" | "30"
/** start-month filter value for postings that don't say when they start */
export const START_UNKNOWN = "unknown"
export interface JobFilters {
  company: string[]
  location: string[]
  category: string[]
  type: string[]
  deadline: DeadlineFilter
  posted: PostedFilter
  /** months "1"-"12" the internship can start in, or START_UNKNOWN */
  start: string[]
  /** degree levels the posting is open to ("ms", "phd", "md"), or "unknown" (lib/degree.ts) */
  degree: string[]
  status: StatusFilter
  /** only postings added since this person's previous visit (the dashboard's "new since" link) */
  newOnly?: boolean
}
export const EMPTY_FILTERS: JobFilters = { company: [], location: [], category: [], type: [], deadline: "", posted: "", start: [], degree: [], status: "live" }
/** "state:CA" in the location filter matches every site in that state */
export const STATE_PREFIX = "state:"
/** "region:bay" in the location filter matches every Bay Area site (isBayArea in lib/data.ts) */
export const BAY_AREA = "region:bay"
/**
 * What the job board shows on a first visit: live drug discovery and development roles in the
 * Bay Area. Students can widen or clear these; Reset comes back here. Settings.defaultView turns it off.
 */
export const DEFAULT_FILTERS: JobFilters = { ...EMPTY_FILTERS, category: ["discovery", "development"], location: [BAY_AREA], status: "live" }

export type BoardTab = "todo" | "saved" | "done"

export interface AppState extends Backend {
  applied: Set<string>
  saved: Set<string>
  toggleApplied: (id: string) => void
  /** First seen after this person's previous visit. */
  isNew: (j: Job) => boolean
  settings: Settings
  setSettings: (patch: Partial<Settings>) => void
  dark: boolean
  openJob: (id: string) => void
  openReport: (jobId?: string) => void
  go: (page: string, jobFilter?: Partial<JobFilters>, tab?: BoardTab) => void
  pendingFilter: Partial<JobFilters> | null
  /** the job board tab a link asked for */
  pendingTab: BoardTab | null
  clearPendingFilter: () => void
  openCommand: () => void
  /** an admin viewing the board as this student (read-only), or null */
  viewingAs: { id: string; name: string | null; email: string } | null
  startViewAs: (studentId: string) => Promise<void>
  stopViewAs: () => void
}

export const AppCtx = createContext<AppState | null>(null)
export const useApp = () => {
  const v = useContext(AppCtx)
  if (!v) throw new Error("AppCtx missing")
  return v
}

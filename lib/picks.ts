import { store, type Job } from "./data"

/**
 * PREVIEW (demo only): how students responded to roles staff highlighted for AICD3 students.
 *
 * The demo has no real students, so each highlighted role gets made-up activity from "Student A", "Student B" ...
 * (seeded, so it's the same on every visit), plus whatever this demo visitor does: opening the role's details and
 * clicking through to the company's posting are recorded in this browser, and saving or marking it applied comes
 * from the visitor's own lists. On the real site this would need a small table of student activity, and students
 * should be told before names are shown to staff (the sign-in page promises saved lists are private).
 */
export type PickAction = "opened" | "posting" | "saved" | "applied"
export const PICK_ACTIONS: [PickAction, string][] = [
  ["opened", "Opened"],
  ["posting", "Went to posting"],
  ["saved", "Saved"],
  ["applied", "Applied"],
]
export interface PickActivity {
  who: string
  /** when they did each action, if they did */
  at: Partial<Record<PickAction, number>>
  /** this demo visitor */
  you?: boolean
}

const KEY = "pickEvents"
type Mine = Record<string, Partial<Record<"opened" | "posting", number>>>

/** Remember this visitor opening a highlighted role or going to its posting (first time only). */
export function recordPickEvent(job: Pick<Job, "id" | "pick"> | null | undefined, action: "opened" | "posting"): void {
  if (!job?.pick) return
  const all = store.get<Mine>(KEY, {})
  if (all[job.id]?.[action]) return
  store.set(KEY, { ...all, [job.id]: { ...all[job.id], [action]: Date.now() } })
}

const STUDENTS = "ABCDEFGHIJKL".split("").map((l) => `Student ${l}`)

function seeded(id: string) {
  let s = [...id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7)
  return () => {
    s = (s * 16807) % 2147483647
    if (s <= 0) s += 2147483646
    return (s - 1) / 2147483646
  }
}

/** Everyone who did anything with a highlighted role, most recently active first. */
export function pickActivity(job: Job, mine: { saved: Set<string>; applied: Set<string> }): PickActivity[] {
  const R = seeded(job.id)
  const since = job.pick?.at ?? Date.now()
  const span = Math.max(36e5, Date.now() - since)
  const when = () => since + Math.floor(R() * span)
  const out: PickActivity[] = []
  for (const who of STUDENTS) {
    if (R() > 0.6) continue
    const at: PickActivity["at"] = { opened: when() }
    if (R() < 0.55) at.posting = Math.max(at.opened!, when())
    if (R() < 0.4) at.saved = Math.max(at.opened!, when())
    if (at.posting && R() < 0.5) at.applied = Math.max(at.posting, when())
    out.push({ who, at })
  }
  const own = store.get<Mine>(KEY, {})[job.id] || {}
  const yours: PickActivity["at"] = { ...own }
  if (mine.saved.has(job.id)) yours.saved = own.opened ?? Date.now()
  if (mine.applied.has(job.id)) yours.applied = own.opened ?? Date.now()
  if (Object.keys(yours).length) out.push({ who: "You (demo visitor)", at: yours, you: true })
  const last = (a: PickActivity) => Math.max(...Object.values(a.at).map(Number))
  return out.sort((a, b) => last(b) - last(a))
}

export const lastActive = (a: PickActivity) => Math.max(...Object.values(a.at).map(Number))

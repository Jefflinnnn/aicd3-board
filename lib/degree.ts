import type { Job } from "./data"

/**
 * Which degree programmes a posting is open to, read from its own text (title, summary, responsibilities and
 * qualifications), for the job board's Degree filter. Nothing is stored: it's worked out on the page, so it covers
 * every posting, old and new, and improves for all of them when these rules do.
 *
 *   ms   Master's students (MS, MPH, MBA ...)
 *   phd  PhD / doctoral students and postdocs
 *   md   PharmD and MD students
 *
 * "Graduate students" or "an advanced degree" without naming one counts as both Master's and PhD. A posting
 * that names no graduate level gets none (the filter's "Not stated").
 */
export type DegreeLevel = "ms" | "phd" | "md"
export const DEGREE_UNKNOWN = "unknown"
export const DEGREE_OPTIONS: [string, string][] = [
  ["ms", "Master's"],
  ["phd", "PhD"],
  ["md", "PharmD or MD"],
  [DEGREE_UNKNOWN, "Not stated"],
]

// letter boundaries rather than \b, so "M.S." and "Ph.D." match and "programs" or "msg" don't
const W = (s: string) => new RegExp(`(?<![A-Za-z])(?:${s})(?![A-Za-z])`, "i")
// a bare "MS" only in a list of degrees ("BS, MS or PhD", "MS/PhD", "MS in ...") so "MS Office" stays out
const MS = W(String.raw`master'?s|masters|m\.\s?s\.|ms\s+(?:student|degree|program|candidate)s?|ms(?=\s*(?:,|/|\s+or\s|\s+and\s|\s+in\s))|(?<=(?:bs|ba|b\.s\.|phd)\W{1,4})ms|m\.?sc|m\.?p\.?h|mph|mba|m\.?eng`)
const PHD = W(String.raw`ph\.?\s?d\.?s?|doctoral|doctorate|post-?docs?|postdoctoral`)
const MD = W(String.raw`pharm\.?\s?d\.?|m\.d\.|md(?=\s*(?:/|,|\s+or|\s+student|\s+candidate|\s+program))|medical\s+students?`)
// generic: graduate students without a level named ("undergraduate" is kept out by the letter boundary)
const GRAD = W(String.raw`graduate\s+(?:students?|programs?|degrees?|level|school|studies|candidates?)|grad\s+students?|advanced\s+degrees?`)

function text(j: Pick<Job, "title" | "summary" | "resp" | "quals">): string {
  return [j.title, j.summary, ...(j.resp || []), ...(j.quals || [])].join("\n")
}

export function degreeLevels(j: Pick<Job, "title" | "summary" | "resp" | "quals">): Set<DegreeLevel> {
  const t = text(j)
  const out = new Set<DegreeLevel>()
  if (MS.test(t)) out.add("ms")
  if (PHD.test(t)) out.add("phd")
  if (MD.test(t)) out.add("md")
  if (!out.has("ms") && !out.has("phd") && GRAD.test(t)) { out.add("ms"); out.add("phd") }
  return out
}

/** The Degree filter: a posting matches when it's open to any selected level ("unknown": it names none). */
export function degreeMatch(selected: string[], levels: Set<DegreeLevel>): boolean {
  return selected.some((v) => (v === DEGREE_UNKNOWN ? levels.size === 0 : levels.has(v as DegreeLevel)))
}

/** "Master's, PhD" for the posting's details, or "" when it doesn't say. */
export function degreeLabel(levels: Set<DegreeLevel>): string {
  return DEGREE_OPTIONS.filter(([k]) => levels.has(k as DegreeLevel)).map(([, label]) => label).join(", ")
}

/**
 * Job board rules that need no database: deadline countdowns, the internship start window, and how an
 * import reads it.
 *
 *   pnpm test
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { TODAY, addDays, applyBy, canStartIn, daysLeft, iso, isLive, startLabel, type Job } from "../lib/data"
import { planImport } from "../lib/importer"

const job = (over: Partial<Job> = {}): Job => ({
  id: "j1", title: "Intern - Research - Drug Metabolism - AI", company: "gilead", location: "Foster City, CA",
  locations: ["Foster City, CA"], category: "discovery", posted: iso(addDays(TODAY, -10)), deadline: "", term: "",
  mode: "Onsite", pay: "", url: "https://gilead.wd1.myworkdayjobs.com/job/R0055519", reqId: "R0055519",
  summary: "", resp: [], quals: [], ...over,
})

describe("deadlines are exclusive", () => {
  it("counts to the day before the listed date (Oct 16 seen on Oct 14: 1 day left)", () => {
    const j = job({ deadline: iso(addDays(TODAY, 2)) })
    assert.equal(daysLeft(j), 1)
    assert.equal(applyBy(j), iso(addDays(TODAY, 1)))
    assert.equal(isLive(j), true)
  })
  it("the day before the listed date is the last day", () => {
    const j = job({ deadline: iso(addDays(TODAY, 1)) })
    assert.equal(daysLeft(j), 0)
    assert.equal(isLive(j), true)
  })
  it("closed on the listed date", () => {
    assert.equal(isLive(job({ deadline: iso(TODAY) })), false)
  })
  it("rolling postings have no countdown", () => {
    assert.equal(daysLeft(job()), null)
    assert.equal(isLive(job()), true)
  })
})

describe("start window", () => {
  it("labels and matches months", () => {
    const j = job({ startFrom: 5, startTo: 7 })
    assert.equal(startLabel(j), "May to July")
    assert.deepEqual([4, 5, 7, 8].map((m) => canStartIn(j, m)), [false, true, true, false])
    assert.equal(startLabel(job({ startFrom: 6, startTo: 6 })), "June")
    assert.equal(startLabel(job()), "")
    assert.equal(canStartIn(job(), 5), false)
  })
  it("wraps the year", () => {
    const j = job({ startFrom: 11, startTo: 2 })
    assert.deepEqual([10, 11, 1, 2, 3].map((m) => canStartIn(j, m)), [false, true, true, true, false])
  })
  it("imports start_from / start_to as numbers or month names, and clears them when a later scrape drops them", () => {
    const row = { title: "Intern - Research - Drug Metabolism - AI", company: "gilead", locations: ["Foster City, CA"], category: "discovery",
      deadline: "", first_seen: iso(TODAY), url: "https://gilead.wd1.myworkdayjobs.com/job/R0055519", req_id: "R0055519",
      description: "Apply AI to DMPK data.", responsibilities: ["Build models"], qualifications: ["PhD student"] }
    const first = planImport(JSON.stringify({ postings: [{ ...row, start_from: 5, start_to: "July" }] }), [], false)
    assert.equal(first.errors.length, 0)
    const added = [...first.add, ...first.stage][0]
    assert.deepEqual([added.startFrom, added.startTo], [5, 7])
    const existing = { ...added, id: "j1" }
    const again = planImport(JSON.stringify({ postings: [{ ...row, start_from: "May", start_to: 7 }] }), [existing], false)
    assert.equal(again.unchanged, 1)
    const dropped = planImport(JSON.stringify({ postings: [row] }), [existing], false)
    assert.equal(dropped.update.length, 1)
    assert.equal(dropped.update[0].startFrom, undefined)
  })
  it("a row marked hold moves a live posting into the review queue with its note; a new one is just staged", () => {
    const existing = { ...job({ category: "discovery", posted: iso(TODAY) }), id: "j1" }
    const row = { title: existing.title, company: "gilead", locations: ["Foster City, CA"], category: "discovery", deadline: "",
      first_seen: iso(TODAY), url: existing.url, req_id: "R0055519", description: "", responsibilities: [], qualifications: [],
      review_reason: "Listed on the careers site but not on Workday", hold: "yes" }
    const plan = planImport(JSON.stringify({ postings: [row] }), [existing], true)
    assert.equal(plan.hold.length, 1)
    assert.equal(plan.hold[0].id, "j1")
    assert.deepEqual(plan.hold[0].review.flags, ["Listed on the careers site but not on Workday"])
    assert.equal(plan.update.length + plan.close.length, 0)   // neither left live nor closed
    const fresh = planImport(JSON.stringify({ postings: [{ ...row, req_id: "R999", url: "https://example.com/new", title: "New role" }] }), [], false)
    assert.equal(fresh.stage.length, 1)
    assert.equal(fresh.hold.length, 0)
  })
  it("a deadline the company extended brings a posting back: live ones update, turned-down ones go back to review", () => {
    const row = { title: "Intern - Computational Toxicology", company: "gilead", locations: ["Foster City, CA"], category: "discovery",
      first_seen: iso(addDays(TODAY, -40)), url: "https://gilead.wd1.myworkdayjobs.com/job/R0077", req_id: "R0077",
      description: "Model liver toxicity.", responsibilities: [], qualifications: [] }
    const later = iso(addDays(TODAY, 20))
    const first = planImport(JSON.stringify({ postings: [{ ...row, deadline: iso(addDays(TODAY, -3)) }] }), [], false)
    const old = { ...[...first.add, ...first.stage][0], id: "j1" }
    assert.equal(isLive(old), false)   // past its deadline: off the board
    // still a live posting (or one marked closed): the new deadline is taken and it's open again
    for (const closed of [false, true]) {
      const p = planImport(JSON.stringify({ postings: [{ ...row, deadline: later }] }), [{ ...old, closed }], true)
      assert.equal(p.update[0]?.deadline, later)
      assert.ok(isLive(p.update[0]))
    }
    // turned down in the review queue (e.g. "showed a bot check" after the old deadline): back to review, with a note
    const rejected = { ...old, review: { flags: ["Showed a bot check"], source: "check" as const, at: 1, status: "rejected" as const, decidedAt: 2 } }
    const p = planImport(JSON.stringify({ postings: [{ ...row, deadline: later }] }), [], true, [rejected])
    assert.equal(p.restage.length, 1)
    assert.equal(p.restage[0].review.status, "pending")
    assert.equal(p.restage[0].deadline, later)
    assert.match(p.restage[0].review.flags[0], /^Deadline extended: the site now says apply by /)
    // the same deadline as before: it stays turned down
    const same = planImport(JSON.stringify({ postings: [{ ...row, deadline: rejected.deadline }] }), [], true, [rejected])
    assert.equal(same.restage.length, 0)
    assert.equal(same.rejected, 1)
    // still waiting in review: the note is added and the new deadline kept
    const pending = { ...rejected, review: { ...rejected.review, status: "pending" as const, decidedAt: undefined } }
    const q = planImport(JSON.stringify({ postings: [{ ...row, deadline: later }] }), [], true, [pending])
    assert.equal(q.restage[0]?.deadline, later)
    assert.match(q.restage[0].review.flags[0], /^Deadline extended/)
  })
  it("a category fixed by the scraper updates the posting", () => {
    const existing = { ...job({ category: "tech", posted: iso(TODAY) }), id: "j1" }
    const row = { title: existing.title, company: "gilead", locations: ["Foster City, CA"], category: "discovery", deadline: "",
      first_seen: iso(TODAY), url: existing.url, req_id: "R0055519", description: "", responsibilities: [], qualifications: [] }
    const plan = planImport(JSON.stringify({ postings: [row] }), [existing], false)
    assert.equal(plan.update[0]?.category, "discovery")
  })
})

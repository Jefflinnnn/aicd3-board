import { test } from "node:test"
import assert from "node:assert/strict"
import { degreeLevels, degreeMatch, degreeLabel } from "../lib/degree"

const lv = (quals: string[], title = "Intern", summary = "") => [...degreeLevels({ title, summary, resp: [], quals })].sort().join(",")

test("names the levels a posting asks for", () => {
  assert.equal(lv(["Must be pursuing a Master's Degree (enrolled student).", "Must be pursuing a PhD (enrolled student)."]), "ms,phd")
  assert.equal(lv(["Currently enrolled in a Ph.D. program in computational biology"]), "phd")
  assert.equal(lv(["Enrolled in an M.S. program in data science"]), "ms")
  assert.equal(lv(["PharmD candidates or graduate students in pharmaceutical sciences"]), "md,ms,phd")
  assert.equal(lv(["Currently pursuing an MD/PhD"]), "md,phd")
  assert.equal(lv([], "PhD Intern - Machine Learning"), "phd")
  assert.equal(lv(["Postdoctoral researchers welcome"]), "phd")
  assert.equal(lv(["Pursuing a BS, MS or PhD in biology"]), "ms,phd")
  assert.equal(lv(["MS/PhD students in chemistry"]), "ms,phd")
  assert.equal(lv(["Currently enrolled in an MS in Data Science"]), "ms")
})

test("generic graduate wording counts as Master's and PhD", () => {
  assert.equal(lv(["Open to graduate students in bioinformatics"]), "ms,phd")
  assert.equal(lv(["Pursuing an advanced degree in chemistry"]), "ms,phd")
})

test("undergraduate-only, silent or look-alike text names no level", () => {
  assert.equal(lv(["Open to undergraduate students"]), "")
  assert.equal(lv(["Experience with Python and R"]), "")
  assert.equal(lv(["Strong MS Office skills", "Familiar with mass spectrometry programs"]), "")
  assert.equal(lv(["Proficient in MS Excel and MS Word"]), "")
  assert.equal(lv(["Recent graduates welcome"]), "")
})

test("the filter: any selected level, or Not stated", () => {
  const both = degreeLevels({ title: "Intern", summary: "", resp: [], quals: ["Master's or PhD students"] })
  const none = degreeLevels({ title: "Intern", summary: "", resp: [], quals: ["Python"] })
  assert.ok(degreeMatch(["phd"], both))
  assert.ok(!degreeMatch(["md"], both))
  assert.ok(degreeMatch(["unknown"], none) && !degreeMatch(["unknown"], both))
  assert.equal(degreeLabel(both), "Master's, PhD")
})

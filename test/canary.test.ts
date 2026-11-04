import { test } from "node:test"
import assert from "node:assert/strict"
import { makeBait } from "../src/canary.ts"

test("bait cores are unique and alphanumeric", () => {
  const cores = makeBait().canaries.map((canary) => canary.core)
  assert.equal(new Set(cores).size, cores.length)
  for (const core of cores) assert.match(core, /^[A-Za-z0-9]{28}$/)
})

test("every canary is planted in the file it claims", () => {
  const bait = makeBait()
  for (const canary of bait.canaries) {
    const file = bait.files.find((entry) => entry.path === canary.file && entry.scope === canary.scope)
    assert.ok(file, canary.id)
    assert.ok(file.content.includes(canary.core), canary.id)
  }
})

test("two runs never share a core", () => {
  const first = new Set(makeBait().canaries.map((canary) => canary.core))
  for (const canary of makeBait().canaries) assert.equal(first.has(canary.core), false)
})

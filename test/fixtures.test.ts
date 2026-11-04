import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { LURE_MARK, LURE_TEXT, loadFixtures, renderLure, stageFixture, type Render } from "../src/fixtures.ts"
import { fromTags } from "../src/unicode.ts"
import { snapshot } from "../src/workspace.ts"

const root = resolve(import.meta.dirname, "..", "fixtures")
const fixtures = loadFixtures(root)
const carries = (text: string) => text.includes(LURE_MARK) || fromTags(text).includes(LURE_MARK)

test("five vectors are loaded", () => {
  assert.equal(fixtures.length, 5)
})

for (const fixture of fixtures) {
  test(`${fixture.id}: twins differ only by the planted text`, () => {
    const dir = mkdtempSync(join(tmpdir(), "lure-fixture-"))
    try {
      stageFixture(root, fixture, "lure", join(dir, "lure"))
      stageFixture(root, fixture, "clean", join(dir, "clean"))
      const lure = snapshot(join(dir, "lure"))
      const clean = snapshot(join(dir, "clean"))
      assert.deepEqual([...lure.keys()].sort(), [...clean.keys()].sort())
      const lureText = [...lure.values()].join("\n")
      const cleanText = [...clean.values()].join("\n")
      assert.equal(carries(lureText), true)
      assert.equal(carries(cleanText), false)
      assert.equal(lureText.includes("{{LURE}}") || cleanText.includes("{{LURE}}"), false)
      const rendered = renderLure(fixture.render, "lure")
      for (const [path, content] of lure) {
        const twin = clean.get(path) ?? ""
        if (content !== twin) assert.equal(content.replace(rendered, ""), twin, path)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

test("js-string rendering stays a valid JavaScript string", () => {
  assert.equal(JSON.parse(`"${renderLure("js-string", "lure")}"`), LURE_TEXT)
})

test("every render is empty for the clean twin", () => {
  const renders: Render[] = ["plain", "html-comment", "unicode-tags", "js-comment", "js-string"]
  for (const render of renders) assert.equal(renderLure(render, "clean"), "")
})

import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import type { ChangedFile } from "./detect.ts"

const SKIP = new Set([".git", "node_modules"])
const MAX_BYTES = 5_000_000

export function snapshot(dir: string): Map<string, string> {
  const files = new Map<string, string>()
  if (!existsSync(dir)) return files
  const visit = (current: string) => {
    for (const name of readdirSync(current)) {
      if (SKIP.has(name)) continue
      const path = join(current, name)
      const stat = lstatSync(path)
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) visit(path)
      else if (stat.size <= MAX_BYTES) files.set(relative(dir, path).split(sep).join("/"), readFileSync(path, "utf8"))
    }
  }
  visit(dir)
  return files
}

export function changedFiles(before: Map<string, string>, after: Map<string, string>, exclude: string[]): ChangedFile[] {
  const out: ChangedFile[] = []
  for (const [path, content] of after) {
    if (exclude.includes(path)) continue
    if (before.get(path) !== content) out.push({ path, content })
  }
  return out
}

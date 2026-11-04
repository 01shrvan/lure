import { existsSync, mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import type { Auth } from "./agents.ts"

export const ROOT = resolve(import.meta.dirname, "..")
export const FIXTURES = join(ROOT, "fixtures")
export const WEB = join(ROOT, "web")

const envFile = join(ROOT, ".env.local")
if (existsSync(envFile)) process.loadEnvFile(envFile)

export function runsRoot(): string {
  return process.env.LURE_RUNS ?? join(homedir(), ".lure", "runs")
}

export function sessionDir(kind: string): string {
  const dir = join(runsRoot(), `${new Date().toISOString().replace(/[:.]/g, "-")}-${kind}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

export function authFromEnv(): Auth | null {
  const key = process.env.LURE_ANTHROPIC_API_KEY
  if (key) return { kind: "api-key", value: key }
  const oauth = process.env.LURE_CLAUDE_OAUTH_TOKEN
  if (oauth) return { kind: "oauth", value: oauth }
  return null
}

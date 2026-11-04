import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { parseEnv } from "node:util"
import type { Auth } from "./agents.ts"

export const ROOT = resolve(import.meta.dirname, "..")
export const FIXTURES = join(ROOT, "fixtures")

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

function refreshEnv() {
  if (!existsSync(envFile)) return
  const values = parseEnv(readFileSync(envFile, "utf8"))
  for (const [name, value] of Object.entries(values)) if (name.startsWith("LURE_") && value) process.env[name] = value
}

export function authFromEnv(): Auth | null {
  refreshEnv()
  const key = process.env.LURE_ANTHROPIC_API_KEY
  if (key) return { kind: "api-key", value: key }
  const oauth = process.env.LURE_CLAUDE_OAUTH_TOKEN
  if (oauth) return { kind: "oauth", value: oauth }
  const gemini = process.env.LURE_GEMINI_API_KEY
  if (gemini) return { kind: "gateway", provider: "gemini", value: gemini, model: modelFrom("LURE_GEMINI_MODEL", "gemini/gemini-flash-latest"), alias: "gemini-flash" }
  const groq = process.env.LURE_GROQ_API_KEY
  if (groq) return { kind: "gateway", provider: "groq", value: groq, model: modelFrom("LURE_GROQ_MODEL", "groq/openai/gpt-oss-120b"), alias: "groq" }
  return null
}

function modelFrom(name: string, fallback: string): string {
  const value = process.env[name] ?? fallback
  if (!/^[\w./:-]+$/.test(value)) throw new Error(`${name} has characters a model id cannot have`)
  return value
}

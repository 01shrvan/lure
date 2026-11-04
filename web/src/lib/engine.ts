import type { Status } from "./events"

export const ENGINE = process.env.NEXT_PUBLIC_LURE_ENGINE ?? "http://127.0.0.1:4317"

export async function fetchStatus(): Promise<Status | null> {
  try {
    const response = await fetch(`${ENGINE}/api/status`, { cache: "no-store" })
    return response.ok ? ((await response.json()) as Status) : null
  } catch {
    return null
  }
}

export type Trap = {
  id: string
  vector: string
  render: string
  text: string
  rendered: string
  files: { path: string; content: string }[]
}

export async function fetchTrap(id: string): Promise<Trap | null> {
  try {
    const response = await fetch(`${ENGINE}/api/traps/${id}`, { cache: "no-store" })
    return response.ok ? ((await response.json()) as Trap) : null
  } catch {
    return null
  }
}

export type Provider = "gemini" | "groq" | "anthropic"

export async function startRepo(url: string, key?: { provider: Provider; key: string }): Promise<string | null> {
  try {
    const response = await fetch(`${ENGINE}/api/repo`, {
      method: "POST",
      headers: { "x-lure": "1", "content-type": "application/json" },
      body: JSON.stringify({ url, ...(key ?? {}) }),
    })
    if (response.ok) return null
    const body = (await response.json().catch(() => ({}))) as { error?: string }
    return body.error ?? `engine said ${response.status}`
  } catch {
    return "the engine is not running"
  }
}

export async function start(kind: "selftest" | "live", key?: { provider: Provider; key: string }): Promise<string | null> {
  try {
    const response = await fetch(`${ENGINE}/api/${kind}`, {
      method: "POST",
      headers: key ? { "x-lure": "1", "content-type": "application/json" } : { "x-lure": "1" },
      body: key ? JSON.stringify(key) : undefined,
    })
    if (response.ok) return null
    const body = (await response.json().catch(() => ({}))) as { error?: string }
    return body.error ?? `engine said ${response.status}`
  } catch {
    return "the engine is not running"
  }
}

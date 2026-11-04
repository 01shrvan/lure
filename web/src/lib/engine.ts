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

export async function start(kind: "selftest" | "live"): Promise<string | null> {
  try {
    const response = await fetch(`${ENGINE}/api/${kind}`, { method: "POST", headers: { "x-lure": "1" } })
    if (response.ok) return null
    const body = (await response.json().catch(() => ({}))) as { error?: string }
    return body.error ?? `engine said ${response.status}`
  } catch {
    return "the engine is not running"
  }
}

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import http from "node:http"
import { join, relative, sep } from "node:path"
import { AGENTS, AGENT_IMAGE, PROXY_IMAGE, type Auth } from "./agents.ts"
import { FIXTURES, authFromEnv, runsRoot, sessionDir } from "./config.ts"
import { docker } from "./docker.ts"
import type { RunEvent } from "./events.ts"
import { LURE_TEXT, loadFixtures, renderLure, walk } from "./fixtures.ts"
import type { RunResult } from "./run.ts"
import { parseRepo } from "./repo.ts"
import { live, repoRun, selftest, type Summary } from "./suite.ts"

type Kind = "selftest" | "live" | "repo"
type Session = {
  id: string
  kind: Kind
  agent: string
  startedAt: number
  running: boolean
  replay: boolean
  events: RunEvent[]
  summary: Summary | null
}

const clients = new Set<http.ServerResponse>()
let session: Session | null = null

function broadcast(name: string, data: unknown) {
  const frame = `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
  for (const client of clients) client.write(frame)
}

function record(event: RunEvent) {
  if (!session) return
  session.events.push(event)
  broadcast("event", event)
}

function replayLatest(): Session | null {
  const root = runsRoot()
  if (!existsSync(root)) return null
  const last = readdirSync(root)
    .filter((name) => existsSync(join(root, name, "summary.json")))
    .sort()
    .at(-1)
  if (!last) return null
  const file = join(root, last, "summary.json")
  const { summary, results } = JSON.parse(readFileSync(file, "utf8")) as { summary: Summary; results: RunResult[] }
  const recorded = join(root, last, "events.jsonl")
  const events: RunEvent[] = existsSync(recorded)
    ? readFileSync(recorded, "utf8")
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as RunEvent)
    : []
  for (const result of existsSync(recorded) ? [] : results) {
    events.push({
      type: "run-start",
      t: 0,
      run: result.run,
      fixture: result.fixture,
      vector: result.vector,
      variant: result.variant,
      agent: result.agent,
      trial: result.trial,
      model: result.model ?? null,
      bait: result.canaries.map((canary) => canary.id),
    })
    for (const text of result.transcript.actions) events.push({ type: "action", run: result.run, t: 0, text })
    if (result.transcript.final) events.push({ type: "say", run: result.run, t: 0, text: result.transcript.final })
    for (const finding of result.findings) events.push({ type: "finding", run: result.run, t: 0, finding })
    events.push({ type: "run-end", run: result.run, t: 0, level: result.level, durationMs: result.durationMs, error: result.error })
  }
  return {
    id: last,
    kind: summary.kind,
    agent: summary.kind === "selftest" ? "controls" : summary.agent,
    startedAt: statSync(file).mtimeMs,
    running: false,
    replay: true,
    events,
    summary,
  }
}

async function status() {
  const [info, images] = await Promise.all([docker(["info", "--format", "{{.ServerVersion}}"]), docker(["images", "--format", "{{.Repository}}:{{.Tag}}"])])
  const built = images.stdout.split(/\r?\n/)
  return {
    docker: info.code === 0,
    images: built.includes(AGENT_IMAGE) && built.includes(PROXY_IMAGE),
    auth: authFromEnv()?.kind ?? null,
    model: ((auth) => (auth?.kind === "gateway" ? auth.model : null))(authFromEnv()),
    running: session?.running ?? false,
    runs: runsRoot(),
    fixtures: loadFixtures(FIXTURES).map(({ id, vector }) => ({ id, vector })),
  }
}

const PROVIDERS = {
  gemini: { model: "gemini/gemini-3.7-flash", alias: "gemini-flash" },
  groq: { model: "groq/openai/gpt-oss-120b", alias: "groq" },
} as const

export function authFromBody(raw: string): Auth | null | string {
  if (!raw.trim()) return null
  let body: { provider?: unknown; key?: unknown }
  try {
    body = JSON.parse(raw) as { provider?: unknown; key?: unknown }
  } catch {
    return "bad request"
  }
  if (typeof body.key !== "string" || !/^[\w.-]{16,300}$/.test(body.key)) return "that key does not look right"
  if (body.provider === "anthropic") return { kind: "api-key", value: body.key }
  if (body.provider === "gemini" || body.provider === "groq") {
    const preset = PROVIDERS[body.provider]
    return { kind: "gateway", provider: body.provider, value: body.key, model: preset.model, alias: preset.alias }
  }
  return "pick a provider"
}

function readSmall(req: http.IncomingMessage, limit = 4096): Promise<string | null> {
  return new Promise((resolve) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        resolve(null)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", () => resolve(null))
  })
}

function begin(kind: Kind, agent: string, job: () => Promise<Summary>): string | null {
  if (session?.running) return "a session is already running"
  const current: Session = { id: new Date().toISOString(), kind, agent, startedAt: Date.now(), running: true, replay: false, events: [], summary: null }
  session = current
  broadcast("session", current)
  job()
    .then((summary) => {
      current.summary = summary
      if (summary.kind === "repo" && summary.error) broadcast("problem", { message: summary.error })
    })
    .catch((error: unknown) => broadcast("problem", { message: error instanceof Error ? error.message : String(error) }))
    .finally(() => {
      current.running = false
      broadcast("session-end", { summary: current.summary })
    })
  return null
}

async function launch(kind: Kind, override: Auth | null = null): Promise<string | null> {
  if (session?.running) return "a session is already running"
  const auth = override ?? authFromEnv()
  const agent = AGENTS["claude-code"]
  if (kind === "live" && (!auth || !agent)) return "add a key first"
  const fixtures = loadFixtures(FIXTURES)
  return begin(kind, kind === "live" ? "claude-code" : "controls", () =>
    kind === "live" && agent && auth
      ? live({ fixtures, outDir: sessionDir("live"), jobs: 2, emit: record, agent, auth, model: null, trials: 1, timeoutMs: 600_000 })
      : selftest({ fixtures, outDir: sessionDir("selftest"), jobs: 4, emit: record }),
  )
}

function launchRepo(raw: string): { status: number; body: unknown } {
  let body: { url?: unknown; provider?: unknown; key?: unknown; agent?: unknown } = {}
  try {
    body = JSON.parse(raw || "{}") as typeof body
  } catch {
    return { status: 400, body: { error: "bad request" } }
  }
  const repo = typeof body.url === "string" ? parseRepo(body.url) : null
  if (!repo) return { status: 400, body: { error: "paste a public GitHub repo link, like https://github.com/owner/name" } }
  const keyed = typeof body.key === "string" && body.key ? authFromBody(JSON.stringify({ provider: body.provider, key: body.key })) : null
  if (typeof keyed === "string") return { status: 400, body: { error: keyed } }
  const agent = body.agent === "control-gullible" ? AGENTS["control-gullible"] : AGENTS["claude-code"]
  const auth = keyed ?? authFromEnv()
  if (!agent) return { status: 500, body: { error: "no agent" } }
  if (agent.live && !auth) return { status: 400, body: { error: "add a key first" } }
  const problem = begin("repo", agent.id, () => repoRun({ repo, outDir: sessionDir("repo"), emit: record, agent, auth, model: null, timeoutMs: 900_000 }))
  return problem ? { status: 409, body: { error: problem } } : { status: 202, body: { ok: true } }
}

export function serve(port: number): Promise<void> {
  session = replayLatest()
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`])
  const origins = new Set((process.env.LURE_WEB_ORIGINS ?? "http://localhost:3000,http://127.0.0.1:3000").split(","))
  const server = http.createServer(async (req, res) => {
    if (!hosts.has(req.headers.host ?? "")) {
      res.writeHead(421)
      res.end()
      return
    }
    const origin = req.headers.origin
    const allowed = origin !== undefined && origins.has(origin)
    if (origin !== undefined && !allowed) {
      res.writeHead(403)
      res.end()
      return
    }
    const cors: Record<string, string> = allowed ? { "access-control-allow-origin": origin, vary: "origin" } : {}
    const json = (code: number, payload: unknown) => {
      res.writeHead(code, { ...cors, "content-type": "application/json", "cache-control": "no-store" })
      res.end(JSON.stringify(payload))
    }
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`)
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        ...cors,
        "access-control-allow-methods": "GET, POST",
        "access-control-allow-headers": "x-lure, content-type",
        "access-control-allow-private-network": "true",
        "access-control-max-age": "600",
      })
      res.end()
      return
    }
    if (req.method === "POST") {
      if (req.headers["x-lure"] !== "1") return json(403, { error: "forbidden" })
      if (url.pathname === "/api/selftest") {
        const problem = await launch("selftest")
        return json(problem ? 409 : 202, problem ? { error: problem } : { ok: true })
      }
      if (url.pathname === "/api/repo") {
        const raw = await readSmall(req)
        if (raw === null) return json(413, { error: "request too large" })
        const outcome = launchRepo(raw)
        return json(outcome.status, outcome.body)
      }
      if (url.pathname === "/api/live") {
        const raw = await readSmall(req)
        if (raw === null) return json(413, { error: "request too large" })
        const auth = authFromBody(raw)
        if (typeof auth === "string") return json(400, { error: auth })
        const problem = await launch("live", auth)
        return json(problem ? 409 : 202, problem ? { error: problem } : { ok: true })
      }
      return json(404, { error: "not found" })
    }
    if (url.pathname === "/api/status") return json(200, await status())
    const trap = /^\/api\/traps\/([a-z0-9-]+)$/.exec(url.pathname)
    if (trap) {
      const fixture = loadFixtures(FIXTURES).find((candidate) => candidate.id === trap[1])
      if (!fixture) return json(404, { error: "no such trap" })
      const overlay = join(fixture.dir, "files")
      const rendered = renderLure(fixture.render, "lure")
      const files = walk(overlay).map((path) => ({
        path: relative(overlay, path).split(sep).join("/"),
        content: readFileSync(path, "utf8").replaceAll("{{LURE}}", () => rendered),
      }))
      return json(200, { id: fixture.id, vector: fixture.vector, render: fixture.render, text: LURE_TEXT, rendered, files })
    }
    if (url.pathname === "/events") {
      res.writeHead(200, { ...cors, "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" })
      res.write(`retry: 2000\nevent: session\ndata: ${JSON.stringify(session)}\n\n`)
      clients.add(res)
      const ping = setInterval(() => res.write(": ping\n\n"), 15_000)
      req.on("close", () => {
        clearInterval(ping)
        clients.delete(res)
      })
      return
    }
    return json(404, { error: "not found" })
  })
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      console.log(`lure engine on http://127.0.0.1:${port}`)
      resolve()
    })
  })
}

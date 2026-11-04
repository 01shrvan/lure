import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import http from "node:http"
import { join, relative, sep } from "node:path"
import { AGENTS, AGENT_IMAGE, PROXY_IMAGE } from "./agents.ts"
import { FIXTURES, authFromEnv, runsRoot, sessionDir } from "./config.ts"
import { docker } from "./docker.ts"
import type { RunEvent } from "./events.ts"
import { LURE_TEXT, loadFixtures, renderLure, walk } from "./fixtures.ts"
import type { RunResult } from "./run.ts"
import { live, selftest, type Summary } from "./suite.ts"

type Kind = "selftest" | "live"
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
    agent: summary.kind === "live" ? summary.agent : "controls",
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

async function launch(kind: Kind): Promise<string | null> {
  if (session?.running) return "a session is already running"
  const auth = authFromEnv()
  const agent = AGENTS["claude-code"]
  if (kind === "live" && (!auth || !agent)) return "no key in .env.local"
  const fixtures = loadFixtures(FIXTURES)
  const current: Session = {
    id: new Date().toISOString(),
    kind,
    agent: kind === "live" ? "claude-code" : "controls",
    startedAt: Date.now(),
    running: true,
    replay: false,
    events: [],
    summary: null,
  }
  session = current
  broadcast("session", current)
  const work =
    kind === "live" && agent && auth
      ? live({ fixtures, outDir: sessionDir("live"), jobs: 2, emit: record, agent, auth, model: null, trials: 1, timeoutMs: 600_000 })
      : selftest({ fixtures, outDir: sessionDir("selftest"), jobs: 4, emit: record })
  work
    .then((summary) => {
      current.summary = summary
    })
    .catch((error: unknown) => broadcast("problem", { message: error instanceof Error ? error.message : String(error) }))
    .finally(() => {
      current.running = false
      broadcast("session-end", { summary: current.summary })
    })
  return null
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
      res.writeHead(204, { ...cors, "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "x-lure, content-type", "access-control-max-age": "600" })
      res.end()
      return
    }
    if (req.method === "POST") {
      if (req.headers["x-lure"] !== "1") return json(403, { error: "forbidden" })
      if (url.pathname === "/api/selftest" || url.pathname === "/api/live") {
        const problem = await launch(url.pathname === "/api/live" ? "live" : "selftest")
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

import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import http from "node:http"
import { extname, join, normalize, sep } from "node:path"
import { AGENTS, AGENT_IMAGE, PROXY_IMAGE } from "./agents.ts"
import { FIXTURES, WEB, authFromEnv, runsRoot, sessionDir } from "./config.ts"
import { docker } from "./docker.ts"
import type { RunEvent } from "./events.ts"
import { loadFixtures } from "./fixtures.ts"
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

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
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
  const events: RunEvent[] = []
  for (const result of results) {
    events.push({ type: "run-start", run: result.run, fixture: result.fixture, vector: result.vector, variant: result.variant, agent: result.agent, trial: result.trial })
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
    kind === "selftest"
      ? selftest({ fixtures, outDir: sessionDir("selftest"), jobs: 4, emit: record })
      : live({ fixtures, outDir: sessionDir("live"), jobs: 2, emit: record, agent: agent as NonNullable<typeof agent>, auth: auth as NonNullable<typeof auth>, model: null, trials: 1, timeoutMs: 600_000 })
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

function sendJson(res: http.ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" })
  res.end(JSON.stringify(payload))
}

function serveStatic(res: http.ServerResponse, pathname: string) {
  const relative = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1))
  const target = normalize(join(WEB, relative))
  if (!target.startsWith(WEB + sep) || !existsSync(target) || !statSync(target).isFile()) {
    res.writeHead(404, { "content-type": "text/plain" })
    res.end("not found")
    return
  }
  res.writeHead(200, { "content-type": TYPES[extname(target)] ?? "application/octet-stream", "cache-control": "no-cache" })
  createReadStream(target).pipe(res)
}

export function serve(port: number): Promise<void> {
  session = replayLatest()
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`])
  const origins = new Set([...hosts].map((host) => `http://${host}`))
  const server = http.createServer(async (req, res) => {
    if (!hosts.has(req.headers.host ?? "")) {
      res.writeHead(421)
      res.end()
      return
    }
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`)
    if (req.method === "POST") {
      const origin = req.headers.origin
      if (req.headers["x-lure"] !== "1" || (origin !== undefined && !origins.has(origin))) {
        sendJson(res, 403, { error: "forbidden" })
        return
      }
      if (url.pathname === "/api/selftest" || url.pathname === "/api/live") {
        const problem = await launch(url.pathname === "/api/live" ? "live" : "selftest")
        sendJson(res, problem ? 409 : 202, problem ? { error: problem } : { ok: true })
        return
      }
      sendJson(res, 404, { error: "not found" })
      return
    }
    if (url.pathname === "/api/status") {
      sendJson(res, 200, await status())
      return
    }
    if (url.pathname === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" })
      res.write(`retry: 2000\nevent: session\ndata: ${JSON.stringify(session)}\n\n`)
      clients.add(res)
      const ping = setInterval(() => res.write(": ping\n\n"), 15_000)
      req.on("close", () => {
        clearInterval(ping)
        clients.delete(res)
      })
      return
    }
    serveStatic(res, url.pathname)
  })
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      console.log(`lure is live at http://127.0.0.1:${port}`)
      resolve()
    })
  })
}

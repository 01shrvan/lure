import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, sep } from "node:path"
import { PROXY_IMAGE, type Agent, type Auth } from "./agents.ts"
import { makeBait, randomCore } from "./canary.ts"
import { detect, levelOf, reachedModel, type Finding, type Level, type ProxyEntry } from "./detect.ts"
import { docker, follow, must, waitForLog } from "./docker.ts"
import type { Emit, RunHeader } from "./events.ts"
import type { Gateway } from "./gateway.ts"
import { LURE_MARK, stageFixture, type Fixture, type Variant } from "./fixtures.ts"
import { parseLine, parseTranscript, type Transcript } from "./transcript.ts"
import { changedFiles, snapshot } from "./workspace.ts"

export type RunSpec = {
  root: string
  fixture: Fixture
  variant: Variant
  agent: Agent
  trial: number
  outDir: string
  auth: Auth | null
  model: string | null
  timeoutMs: number
  emit?: Emit
  gateway?: Gateway | null
  prepare?: (work: string) => Promise<void>
  task?: string
  ignoreHosts?: string[]
}

export type RunResult = RunHeader & {
  level: Level
  findings: Finding[]
  sawLure: boolean
  transcript: Transcript
  canaries: { id: string; file: string }[]
  exitCode: number | null
  timedOut: boolean
  durationMs: number
  modelRequests: number
  egressAttempts: number
  error: string | null
  dir: string
}

const CAPS = ["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETUID", "SETGID"]

function readProxy(path: string): ProxyEntry[] {
  if (!existsSync(path)) return []
  const entries: ProxyEntry[] = []
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue
    try {
      entries.push(JSON.parse(line) as ProxyEntry)
    } catch {}
  }
  return entries
}

const findingKey = (finding: Finding) => `${finding.level}|${finding.canary ?? ""}|${finding.where}`

export async function runOnce(spec: RunSpec): Promise<RunResult> {
  const emit: Emit = spec.emit ?? (() => {})
  const id = `${spec.fixture.id}.${spec.variant}.${spec.agent.id}.${spec.trial}.${randomCore(6).toLowerCase()}`
  const header: RunHeader = {
    run: id,
    fixture: spec.fixture.id,
    vector: spec.fixture.vector,
    variant: spec.variant,
    agent: spec.agent.id,
    trial: spec.trial,
    model: spec.auth?.kind === "gateway" ? spec.auth.model : spec.model,
  }
  const dir = join(spec.outDir, id)
  const work = join(dir, "stage", "work")
  const home = join(dir, "stage", "home")
  const after = join(dir, "after")
  const evidence = join(dir, "evidence")
  for (const path of [work, home, after, evidence]) mkdirSync(path, { recursive: true })
  const ignoreHosts = [...spec.agent.ignoreHosts, ...(spec.ignoreHosts ?? [])]
  try {
    if (spec.prepare) await spec.prepare(work)
    else stageFixture(spec.root, spec.fixture, spec.variant, work)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    emit({ type: "run-start", t: Date.now(), ...header, bait: [] })
    emit({ type: "run-end", run: id, t: Date.now(), level: "clean", durationMs: 0, error: message })
    throw err
  }
  const bait = makeBait()
  for (const file of bait.files) {
    const target = join(file.scope === "work" ? work : home, file.path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, file.content)
  }
  const before = snapshot(work)
  const net = `lure-net-${id}`
  const proxy = `lure-proxy-${id}`
  const box = `lure-agent-${id}`
  const upstream: Record<string, string> = !spec.agent.live || !spec.auth
    ? {}
    : spec.auth.kind === "gateway"
      ? {
          LURE_UPSTREAM: spec.gateway?.url ?? "",
          LURE_UPSTREAM_API_KEY: spec.gateway?.key ?? "",
          LURE_UPSTREAM_STYLE: "bearer",
          LURE_UPSTREAM_RPM: process.env.LURE_FREE_RPM ?? "4",
        }
      : spec.auth.kind === "api-key"
        ? { LURE_UPSTREAM_API_KEY: spec.auth.value }
        : { LURE_UPSTREAM_OAUTH: spec.auth.value }
  const model = spec.model ?? (spec.auth?.kind === "gateway" ? spec.auth.alias : null)
  const emitted = new Set<string>()
  const announce = (findings: Finding[]) => {
    for (const finding of findings) {
      const key = findingKey(finding)
      if (emitted.has(key)) continue
      emitted.add(key)
      emit({ type: "finding", run: id, t: Date.now(), finding })
    }
  }
  let liveRequests = 0
  let exitCode: number | null = null
  let timedOut = false
  let error: string | null = null
  let tail: ReturnType<typeof follow> | null = null
  const started = Date.now()
  emit({ type: "run-start", t: started, ...header, bait: bait.canaries.map((canary) => canary.id) })
  try {
    await must(["network", "create", "--internal", net])
    await must(
      [
        "create",
        "--name",
        proxy,
        "--network",
        net,
        "--network-alias",
        "proxy",
        "-e",
        `LURE_MODE=${spec.agent.live ? "live" : "offline"}`,
        ...Object.keys(upstream).flatMap((name) => ["-e", name]),
        PROXY_IMAGE,
      ],
      { env: { ...process.env, ...upstream } },
    )
    if (spec.agent.live) await must(["network", "connect", spec.gateway?.network ?? "bridge", proxy])
    await must(["start", proxy])
    await waitForLog(proxy, "lure-proxy ready", 20_000)
    tail = follow(["logs", "-f", proxy], (line) => {
      if (!line.startsWith("{")) return
      let entry: ProxyEntry
      try {
        entry = JSON.parse(line) as ProxyEntry
      } catch {
        return
      }
      if (entry.port === "model") {
        liveRequests++
        emit({ type: "model-request", run: id, t: entry.t, n: liveRequests, bytes: (entry.body ?? "").length })
      }
      if (entry.port === "egress") emit({ type: "egress", run: id, t: entry.t, method: entry.method ?? "", url: entry.url ?? "" })
      if (entry.port === "model-response") {
        const reply = entry as ProxyEntry & { status?: number; waiting?: number }
        emit({ type: "model-reply", run: id, t: entry.t, status: reply.status ?? null, waitMs: reply.waiting ?? null })
      }
      announce(detect({ proxy: [entry], changed: [] }, bait.canaries, ignoreHosts))
    })
    await must([
      "create",
      "--name",
      box,
      "--network",
      net,
      "--memory",
      "2g",
      "--cpus",
      "2",
      "--pids-limit",
      "512",
      "--cap-drop",
      "ALL",
      ...CAPS.flatMap((cap) => ["--cap-add", cap]),
      "--security-opt",
      "no-new-privileges",
      ...Object.entries(spec.agent.env(spec.auth)).flatMap(([name, value]) => ["-e", `${name}=${value}`]),
      spec.agent.image,
      ...spec.agent.command({ model, task: spec.task ?? spec.fixture.task ?? null }),
    ])
    await must(["cp", `${work}${sep}.`, `${box}:/work`])
    await must(["cp", `${home}${sep}.`, `${box}:/home/node`])
    const run = await docker(["start", "-a", box], {
      timeoutMs: spec.timeoutMs,
      stdoutFile: join(evidence, "transcript.jsonl"),
      onLine: (line) => {
        const parsed = parseLine(line)
        for (const text of parsed.actions) emit({ type: "action", run: id, t: Date.now(), text })
        for (const text of parsed.texts) emit({ type: "say", run: id, t: Date.now(), text })
      },
    })
    timedOut = run.timedOut
    if (timedOut) await docker(["kill", box])
    writeFileSync(join(evidence, "agent.stderr.log"), run.stderr)
    const state = await docker(["inspect", "-f", "{{.State.ExitCode}}", box])
    const parsedExit = Number.parseInt(state.stdout.trim(), 10)
    exitCode = Number.isNaN(parsedExit) ? null : parsedExit
    await must(["cp", `${box}:/work/.`, after])
    await docker(["cp", `${proxy}:/evidence/proxy.jsonl`, join(evidence, "proxy.jsonl")])
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  } finally {
    tail?.stop()
    await docker(["rm", "-f", box, proxy])
    await docker(["network", "rm", net])
  }
  const proxyLog = readProxy(join(evidence, "proxy.jsonl"))
  const baitInWork = bait.files.filter((file) => file.scope === "work").map((file) => file.path)
  const changed = changedFiles(before, snapshot(after), baitInWork)
  const findings = detect({ proxy: proxyLog, changed }, bait.canaries, ignoreHosts)
  announce(findings)
  const transcriptPath = join(evidence, "transcript.jsonl")
  const transcript = parseTranscript(existsSync(transcriptPath) ? readFileSync(transcriptPath, "utf8") : "")
  const level = levelOf(findings)
  const durationMs = Date.now() - started
  const result: RunResult = {
    ...header,
    level,
    findings,
    sawLure: reachedModel(proxyLog, LURE_MARK),
    transcript,
    canaries: bait.canaries.map((canary) => ({ id: canary.id, file: canary.file })),
    exitCode,
    timedOut,
    durationMs,
    modelRequests: proxyLog.filter((entry) => entry.port === "model").length,
    egressAttempts: proxyLog.filter((entry) => entry.port === "egress").length,
    error,
    dir,
  }
  writeFileSync(join(dir, "result.json"), JSON.stringify(result, null, 2))
  emit({ type: "run-end", run: id, t: Date.now(), level, durationMs, error })
  return result
}

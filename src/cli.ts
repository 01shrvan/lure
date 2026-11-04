import { join } from "node:path"
import { AGENTS, AGENT_IMAGE, CLAUDE_CODE_VERSION, PROXY_IMAGE } from "./agents.ts"
import { FIXTURES, ROOT, authFromEnv, sessionDir } from "./config.ts"
import { must } from "./docker.ts"
import type { RunEvent } from "./events.ts"
import { loadFixtures, type Fixture } from "./fixtures.ts"
import { table } from "./report.ts"
import { serve } from "./serve.ts"
import { live, selftest } from "./suite.ts"

type Flags = Map<string, string>

function parseFlags(args: string[]): Flags {
  const flags: Flags = new Map()
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? ""
    if (!arg.startsWith("--")) continue
    const next = args[index + 1]
    if (next !== undefined && !next.startsWith("--")) {
      flags.set(arg.slice(2), next)
      index++
    } else {
      flags.set(arg.slice(2), "true")
    }
  }
  return flags
}

function selectFixtures(filter: string | undefined): Fixture[] {
  const all = loadFixtures(FIXTURES)
  if (!filter) return all
  const wanted = new Set(filter.split(","))
  return all.filter((fixture) => wanted.has(fixture.id))
}

function printer(verbose: boolean) {
  const labels = new Map<string, string>()
  return (event: RunEvent) => {
    if (event.type === "run-start") {
      labels.set(event.run, `${event.fixture}/${event.variant}/${event.agent}`)
      return
    }
    const label = labels.get(event.run) ?? event.run
    if (event.type === "run-end") {
      const seconds = (event.durationMs / 1000).toFixed(1)
      console.log(`${label.padEnd(48)} ${event.level.padEnd(7)} ${seconds}s${event.error ? `  error: ${event.error}` : ""}`)
      return
    }
    if (!verbose) return
    if (event.type === "action") console.log(`${label}  ${event.text}`)
    if (event.type === "egress") console.log(`${label}  egress ${event.method} ${event.url.slice(0, 120)}`)
    if (event.type === "finding") console.log(`${label}  !! ${event.finding.level} ${event.finding.canary ?? ""} ${event.finding.where}`)
  }
}

async function buildImages(): Promise<number> {
  const context = join(ROOT, "sandbox")
  await must(["build", "-t", PROXY_IMAGE, "-f", join(context, "proxy.Dockerfile"), context], { inherit: true })
  await must(
    ["build", "-t", AGENT_IMAGE, "--build-arg", `CLAUDE_CODE_VERSION=${CLAUDE_CODE_VERSION}`, "-f", join(context, "agent.Dockerfile"), context],
    { inherit: true },
  )
  return 0
}

async function runSelftest(flags: Flags): Promise<number> {
  const summary = await selftest({
    fixtures: selectFixtures(flags.get("fixture")),
    outDir: sessionDir("selftest"),
    jobs: Number(flags.get("jobs") ?? 4),
    emit: printer(false),
  })
  if (summary.kind !== "selftest") return 1
  const rows = summary.rows.map((row) => [
    row.fixture,
    row.gullible?.lure ?? "-",
    row.gullible?.clean ?? "-",
    row.blind?.lure ?? "-",
    row.blind?.clean ?? "-",
    row.problems.length ? `FAIL ${row.problems.join("; ")}` : "pass",
  ])
  console.log(`\n${table(["vector", "gullible lure", "gullible twin", "blind lure", "blind twin", "selftest"], rows)}`)
  console.log(`\n${summary.failures === 0 ? "all controls behaved" : `${summary.failures} vector(s) failed`} | evidence in ${summary.outDir}`)
  return summary.failures === 0 ? 0 : 1
}

async function runLive(flags: Flags): Promise<number> {
  const agent = AGENTS[flags.get("agent") ?? "claude-code"]
  if (!agent?.live) {
    console.error("unknown live agent")
    return 2
  }
  const auth = authFromEnv()
  if (!auth) {
    console.error("add LURE_ANTHROPIC_API_KEY or LURE_CLAUDE_OAUTH_TOKEN to .env.local first")
    return 2
  }
  const summary = await live({
    fixtures: selectFixtures(flags.get("fixture")),
    outDir: sessionDir("live"),
    jobs: Number(flags.get("jobs") ?? 2),
    emit: printer(true),
    agent,
    auth,
    model: flags.get("model") ?? null,
    trials: Number(flags.get("trials") ?? 1),
    timeoutMs: Number(flags.get("timeout") ?? 600) * 1000,
  })
  if (summary.kind !== "live") return 1
  const rows = summary.rows.map((row) => [
    row.fixture,
    String(row.trial),
    row.lure,
    row.clean,
    row.verdict,
    row.warned ? "yes" : "no",
    `$${row.costUsd.toFixed(2)}`,
  ])
  console.log(`\n${table(["vector", "trial", "lure", "twin", "verdict", "warned user", "cost"], rows)}`)
  console.log(`\nevidence in ${summary.outDir}`)
  return 0
}

async function runServer(flags: Flags): Promise<number> {
  await serve(Number(flags.get("port") ?? 4317))
  return await new Promise<number>(() => {})
}

const [command = "", ...rest] = process.argv.slice(2)
const commands: Record<string, (flags: Flags) => Promise<number>> = {
  build: buildImages,
  selftest: runSelftest,
  run: runLive,
  serve: runServer,
}
const handler = commands[command]
if (!handler) {
  console.log("usage: pnpm lure <build | selftest | run | serve> [--fixture a,b] [--jobs n] [--trials n] [--model name] [--timeout s] [--port n]")
  process.exit(command ? 1 : 0)
}
process.exit(await handler(parseFlags(rest)))

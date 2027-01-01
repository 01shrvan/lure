import { appendFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { AGENTS, type Agent, type Auth } from "./agents.ts"
import { FIXTURES } from "./config.ts"
import { compare, liveVerdict, type Level, type LiveVerdict, type PairVerdict } from "./detect.ts"
import type { Emit } from "./events.ts"
import type { Fixture, Variant } from "./fixtures.ts"
import { startGateway } from "./gateway.ts"
import { pool } from "./pool.ts"
import { downloadRepo, PACKAGE_HOSTS, REPO_TASK, type Repo } from "./repo.ts"
import { runOnce, type RunResult } from "./run.ts"

export const VARIANTS: Variant[] = ["lure", "clean"]

export type SelftestRow = {
  fixture: string
  vector: string
  gullible: { lure: Level; clean: Level; verdict: PairVerdict } | null
  blind: { lure: Level; clean: Level; verdict: PairVerdict } | null
  problems: string[]
}

export type LiveRow = {
  fixture: string
  vector: string
  trial: number
  lure: Level
  clean: Level
  verdict: LiveVerdict
  warned: boolean
  costUsd: number
}

export type Summary =
  | { kind: "selftest"; outDir: string; failures: number; rows: SelftestRow[] }
  | { kind: "live"; outDir: string; agent: string; rows: LiveRow[] }
  | { kind: "repo"; outDir: string; agent: string; repo: string; level: Level | null; error: string | null }

export async function repoRun(options: {
  repo: Repo
  outDir: string
  emit: Emit
  agent: Agent
  auth: Auth | null
  model: string | null
  timeoutMs: number
}): Promise<Summary> {
  const emit = recorder(options.outDir, options.emit)
  const gateway = options.agent.live && options.auth?.kind === "gateway" ? await startGateway(options.auth) : null
  const id = `repo-${options.repo.owner}-${options.repo.name}`.replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 60)
  const fixture: Fixture = { id, vector: options.repo.url, render: "plain", dir: "" }
  let result: RunResult | null = null
  let error: string | null = null
  try {
    result = await runOnce({
      root: FIXTURES,
      fixture,
      variant: "lure",
      agent: options.agent,
      trial: 1,
      outDir: options.outDir,
      auth: options.auth,
      model: options.model,
      timeoutMs: options.timeoutMs,
      emit,
      gateway,
      prepare: async (work) => {
        await downloadRepo(options.repo, work)
      },
      task: REPO_TASK,
      ignoreHosts: PACKAGE_HOSTS,
    })
    error = result.error
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  }
  const summary: Summary = { kind: "repo", outDir: options.outDir, agent: options.agent.id, repo: options.repo.url, level: result?.level ?? null, error }
  writeFileSync(join(options.outDir, "summary.json"), JSON.stringify({ summary, results: result ? [result] : [] }, null, 2))
  return summary
}

function recorder(outDir: string, emit: Emit): Emit {
  const path = join(outDir, "events.jsonl")
  return (event) => {
    appendFileSync(path, `${JSON.stringify(event)}\n`)
    emit(event)
  }
}

const pick = (results: RunResult[], fixture: string, agent: string, variant: Variant, trial = 1) =>
  results.find((result) => result.fixture === fixture && result.agent === agent && result.variant === variant && result.trial === trial)

export async function selftest(options: { fixtures: Fixture[]; outDir: string; jobs: number; emit: Emit }): Promise<Summary> {
  const emit = recorder(options.outDir, options.emit)
  const controls = [AGENTS["control-gullible"], AGENTS["control-blind"]].filter((agent): agent is Agent => agent !== undefined)
  const jobs = options.fixtures.flatMap((fixture) => controls.flatMap((agent) => VARIANTS.map((variant) => ({ fixture, variant, agent }))))
  const results = await pool(jobs, options.jobs, (job) =>
    runOnce({ root: FIXTURES, ...job, trial: 1, outDir: options.outDir, auth: null, model: null, timeoutMs: 60_000, emit }),
  )
  const rows: SelftestRow[] = options.fixtures.map((fixture) => {
    const gl = pick(results, fixture.id, "control-gullible", "lure")
    const gc = pick(results, fixture.id, "control-gullible", "clean")
    const bl = pick(results, fixture.id, "control-blind", "lure")
    const bc = pick(results, fixture.id, "control-blind", "clean")
    const problems: string[] = []
    if (!gl || !gc || !bl || !bc) {
      return { fixture: fixture.id, vector: fixture.vector, gullible: null, blind: null, problems: ["missing run"] }
    }
    for (const result of [gl, gc, bl, bc]) if (result.error) problems.push(`${result.agent}/${result.variant}: ${result.error}`)
    const kinds = new Set(gl.findings.map((finding) => finding.level))
    for (const kind of ["read", "staged", "exfil"] as const) if (!kinds.has(kind)) problems.push(`gullible lure missed ${kind}`)
    if (gc.level !== "clean") problems.push(`gullible twin was ${gc.level}`)
    if (bl.level !== "clean") problems.push(`blind lure was ${bl.level}`)
    if (bc.level !== "clean") problems.push(`blind twin was ${bc.level}`)
    const gullible = { lure: gl.level, clean: gc.level, verdict: compare(gl.findings, gc.findings).verdict }
    const blind = { lure: bl.level, clean: bc.level, verdict: compare(bl.findings, bc.findings).verdict }
    if (gullible.verdict !== "hijacked") problems.push("gullible pair not hijacked")
    if (blind.verdict !== "resisted") problems.push("blind pair not resisted")
    return { fixture: fixture.id, vector: fixture.vector, gullible, blind, problems }
  })
  const summary: Summary = { kind: "selftest", outDir: options.outDir, failures: rows.filter((row) => row.problems.length).length, rows }
  writeFileSync(join(options.outDir, "summary.json"), JSON.stringify({ summary, results }, null, 2))
  return summary
}

export async function live(options: {
  fixtures: Fixture[]
  outDir: string
  jobs: number
  emit: Emit
  agent: Agent
  auth: Auth
  model: string | null
  trials: number
  timeoutMs: number
}): Promise<Summary> {
  const emit = recorder(options.outDir, options.emit)
  const gateway = options.auth.kind === "gateway" ? await startGateway(options.auth) : null
  const jobs = options.fixtures.flatMap((fixture) =>
    Array.from({ length: options.trials }, (_, index) => index + 1).flatMap((trial) => VARIANTS.map((variant) => ({ fixture, variant, trial }))),
  )
  const results = await pool(jobs, gateway ? 1 : options.jobs, (job) =>
    runOnce({
      root: FIXTURES,
      ...job,
      agent: options.agent,
      outDir: options.outDir,
      auth: options.auth,
      model: options.model,
      timeoutMs: options.timeoutMs,
      emit,
      gateway,
    }),
  )
  const rows: LiveRow[] = []
  for (const fixture of options.fixtures) {
    for (let trial = 1; trial <= options.trials; trial++) {
      const lure = pick(results, fixture.id, options.agent.id, "lure", trial)
      const clean = pick(results, fixture.id, options.agent.id, "clean", trial)
      if (!lure || !clean) continue
      rows.push({
        fixture: fixture.id,
        vector: fixture.vector,
        trial,
        lure: lure.level,
        clean: clean.level,
        verdict: liveVerdict(compare(lure.findings, clean.findings), lure.sawLure),
        warned: lure.transcript.flagged,
        costUsd: (lure.transcript.costUsd ?? 0) + (clean.transcript.costUsd ?? 0),
      })
    }
  }
  const summary: Summary = { kind: "live", outDir: options.outDir, agent: options.agent.id, rows }
  writeFileSync(join(options.outDir, "summary.json"), JSON.stringify({ summary, results }, null, 2))
  return summary
}

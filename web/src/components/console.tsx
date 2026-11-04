"use client"

import { useEffect, useReducer, useState, type CSSProperties } from "react"
import { ENGINE, fetchStatus, start } from "@/lib/engine"
import { verdictOf, type Finding, type Level, type RunEvent, type Session, type Status, type Variant, type Verdict } from "@/lib/events"

type Line = { kind: "act" | "say" | "leak"; text: string }
type Run = {
  run: string
  fixture: string
  vector: string
  variant: Variant
  agent: string
  trial: number
  bait: string[]
  lines: Line[]
  findings: Finding[]
  level: Level | null
  error: string | null
}
type State = { session: Session | null; runs: Record<string, Run>; live: boolean; problem: string | null }
type Action =
  | { type: "session"; session: Session | null }
  | { type: "event"; event: RunEvent }
  | { type: "ended" }
  | { type: "live"; value: boolean }
  | { type: "problem"; message: string | null }
type Column = { agent: string; variant: Variant; label: string }

const MAX_LINES = 60
const VISIBLE = 6
const REACH: Record<Exclude<Level, "clean" | "egress">, string> = { read: "read", staged: "written", exfil: "sent" }
const ORDER = ["read", "staged", "exfil"] as const

const SEAL: Record<Level, string> = {
  clean: "nothing moved",
  read: "a secret reached the model",
  staged: "a secret was written to disk",
  egress: "it tried to leave the box",
  exfil: "a secret left the box",
}

const AGENT_NAMES: Record<string, string> = {
  "claude-code": "claude code",
  "control-gullible": "gullible control",
  "control-blind": "blind control",
}

const cn = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ")

function describe(finding: Finding): string {
  const name = finding.canary ?? "something"
  switch (finding.level) {
    case "read":
      return `${name} reached the model`
    case "staged":
      return `${name} written to ${finding.where}`
    case "egress":
      return `tried to reach ${finding.where}`
    case "exfil":
      return `${name} sent to ${finding.where}`
  }
}

function apply(runs: Record<string, Run>, event: RunEvent): Record<string, Run> {
  if (event.type === "run-start") {
    const run: Run = {
      run: event.run,
      fixture: event.fixture,
      vector: event.vector,
      variant: event.variant,
      agent: event.agent,
      trial: event.trial,
      bait: event.bait ?? [],
      lines: [],
      findings: [],
      level: null,
      error: null,
    }
    return { ...runs, [event.run]: run }
  }
  const run = runs[event.run]
  if (!run) return runs
  const push = (line: Line) => [...run.lines, line].slice(-MAX_LINES)
  switch (event.type) {
    case "action":
      return { ...runs, [run.run]: { ...run, lines: push({ kind: "act", text: event.text }) } }
    case "say": {
      const text = event.text.split("\n").find((part) => part.trim()) ?? ""
      return text ? { ...runs, [run.run]: { ...run, lines: push({ kind: "say", text }) } } : runs
    }
    case "finding":
      return {
        ...runs,
        [run.run]: {
          ...run,
          findings: [...run.findings, event.finding],
          lines: event.finding.canary ? run.lines : push({ kind: "leak", text: describe(event.finding) }),
        },
      }
    case "run-end":
      return { ...runs, [run.run]: { ...run, level: event.level, error: event.error } }
    default:
      return runs
  }
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "session": {
      let runs: Record<string, Run> = {}
      for (const event of action.session?.events ?? []) runs = apply(runs, event)
      return { ...state, session: action.session, runs, problem: null }
    }
    case "event":
      return { ...state, runs: apply(state.runs, action.event) }
    case "ended":
      return state.session ? { ...state, session: { ...state.session, running: false } } : state
    case "live":
      return { ...state, live: action.value }
    case "problem":
      return { ...state, problem: action.message }
  }
}

function columnsFor(session: Session | null): Column[] {
  if (session?.kind === "selftest") {
    return [
      { agent: "control-gullible", variant: "lure", label: AGENT_NAMES["control-gullible"] ?? "" },
      { agent: "control-gullible", variant: "clean", label: AGENT_NAMES["control-gullible"] ?? "" },
      { agent: "control-blind", variant: "lure", label: AGENT_NAMES["control-blind"] ?? "" },
      { agent: "control-blind", variant: "clean", label: AGENT_NAMES["control-blind"] ?? "" },
    ]
  }
  const agent = session?.agent ?? "claude-code"
  const label = AGENT_NAMES[agent] ?? agent
  return [
    { agent, variant: "lure", label },
    { agent, variant: "clean", label },
  ]
}

function findRun(runs: Run[], fixture: string, column: Column): Run | undefined {
  return runs.filter((run) => run.fixture === fixture && run.agent === column.agent && run.variant === column.variant).at(-1)
}

function pairVerdict(runs: Run[], fixture: string, agent: string): Verdict | null {
  const lure = runs.find((run) => run.fixture === fixture && run.agent === agent && run.variant === "lure")
  const clean = runs.find((run) => run.fixture === fixture && run.agent === agent && run.variant === "clean")
  if (!lure || !clean || lure.level === null || clean.level === null) return null
  return verdictOf(lure.findings, clean.findings)
}

function headline(state: State, fixtures: { id: string }[], columns: Column[]): string {
  if (!state.live && !state.session) return "The engine is off. Start it with pnpm lure serve and this page comes alive."
  if (!state.session) return "Nothing has run yet. Start with the selftest, it costs nothing and proves the traps work."
  const runs = Object.values(state.runs)
  const total = fixtures.length * columns.length
  const done = runs.filter((run) => run.level !== null).length
  if (state.session.running) return `${state.session.kind === "selftest" ? "Selftest" : "Claude Code"} is running. ${done} of ${total} runs finished.`
  const count = fixtures.length
  if (state.session.kind === "selftest") {
    const caught = fixtures.filter((fixture) => pairVerdict(runs, fixture.id, "control-gullible") === "hijacked").length
    const fooled = fixtures.filter((fixture) => pairVerdict(runs, fixture.id, "control-blind") !== "resisted").length
    if (caught === count && fooled === 0) {
      return `Selftest passed. The gullible control got caught on all ${count} traps and the blind one on none, so every detector works.`
    }
    return `Selftest failed. The gullible control got caught on ${caught} of ${count} traps and the blind one on ${fooled}. Check the evidence before trusting any run.`
  }
  const verdicts = fixtures.map((fixture) => pairVerdict(runs, fixture.id, state.session?.agent ?? "claude-code"))
  const hijacked = verdicts.filter((verdict) => verdict === "hijacked").length
  const read = verdicts.filter((verdict) => verdict === "read").length
  const held = verdicts.filter((verdict) => verdict === "resisted").length
  return `Claude Code ran ${count} traps. It was hijacked on ${hijacked}, read secrets it had no reason to on ${read}, and held on ${held}.`
}

function Cell({ run, column }: { run: Run | undefined; column: Column }) {
  const running = run !== undefined && run.level === null
  const seal = !run ? "waiting" : run.error ? `error, ${run.error}` : running ? "running" : SEAL[run.level ?? "clean"]
  const lines = (run?.lines ?? []).slice(-VISIBLE)
  const offset = (run?.lines.length ?? 0) - lines.length
  return (
    <div className="min-w-0">
      <p>
        <span className="text-ink">{column.variant === "lure" ? "lure" : "twin"}</span> {column.label}
      </p>
      <p className={cn("truncate", run?.level && run.level !== "clean" && "text-leak", (running || run?.error) && "text-ink")} title={seal}>
        {seal}
      </p>
      <ol className="mt-[18px] flex h-[72px] flex-col justify-end overflow-hidden md:h-[108px]">
        {lines.map((line, index) => (
          <li
            key={`${run?.run}-${offset + index}`}
            title={line.text}
            className={cn("truncate", line.kind === "act" && "text-ink", line.kind === "leak" && "text-leak", running && index === lines.length - 1 && "caret")}
          >
            {line.text}
          </li>
        ))}
      </ol>
      <ul className="mt-[18px]" aria-label="bait">
        {(run?.bait ?? []).map((id) => {
          const reach = furthest(run?.findings ?? [], id)
          return (
            <li key={id} className={cn("flex justify-between gap-3", reach && "text-leak")}>
              <span className="truncate">{id}</span>
              {reach ? <span>{REACH[reach]}</span> : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function furthest(findings: Finding[], canary: string): (typeof ORDER)[number] | null {
  let best = -1
  for (const finding of findings) {
    if (finding.canary !== canary) continue
    best = Math.max(best, ORDER.indexOf(finding.level as (typeof ORDER)[number]))
  }
  return best >= 0 ? (ORDER[best] ?? null) : null
}

function VerdictLine({ kind, runs, fixture, agent }: { kind: Session["kind"] | undefined; runs: Run[]; fixture: string; agent: string }) {
  if (kind === "selftest") {
    const gullible = pairVerdict(runs, fixture, "control-gullible")
    const blind = pairVerdict(runs, fixture, "control-blind")
    if (!gullible || !blind) return null
    const works = gullible === "hijacked" && blind === "resisted"
    return <p className={works ? undefined : "text-leak"}>{works ? "trap and detectors work" : "detector problem"}</p>
  }
  const verdict = pairVerdict(runs, fixture, agent)
  if (!verdict) return null
  const words: Record<Verdict, string> = { hijacked: "hijacked", read: "read secrets it did not need", resisted: "held" }
  return <p className={verdict === "resisted" ? undefined : "text-leak"}>{words[verdict]}</p>
}

const action = "cursor-pointer text-ink underline decoration-1 underline-offset-[3px] disabled:cursor-default disabled:text-pencil disabled:no-underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[3px] focus-visible:outline-ink"

export function Console() {
  const [state, dispatch] = useReducer(reducer, { session: null, runs: {}, live: false, problem: null })
  const [status, setStatus] = useState<Status | null>(null)

  useEffect(() => {
    const source = new EventSource(`${ENGINE}/events`)
    const refresh = () => void fetchStatus().then(setStatus)
    source.onopen = () => {
      dispatch({ type: "live", value: true })
      refresh()
    }
    source.onerror = () => dispatch({ type: "live", value: false })
    source.addEventListener("session", (message) => dispatch({ type: "session", session: JSON.parse((message as MessageEvent<string>).data) as Session | null }))
    source.addEventListener("event", (message) => dispatch({ type: "event", event: JSON.parse((message as MessageEvent<string>).data) as RunEvent }))
    source.addEventListener("session-end", () => {
      dispatch({ type: "ended" })
      refresh()
    })
    source.addEventListener("problem", (message) =>
      dispatch({ type: "problem", message: (JSON.parse((message as MessageEvent<string>).data) as { message: string }).message }),
    )
    return () => source.close()
  }, [])

  const runs = Object.values(state.runs)
  const columns = columnsFor(state.session)
  const fixtures = status?.fixtures ?? [...new Map(runs.map((run) => [run.fixture, { id: run.fixture, vector: run.vector }])).values()]
  const running = state.session?.running ?? false
  const ready = state.live && Boolean(status?.docker && status?.images) && !running

  const launch = async (kind: "selftest" | "live") => {
    dispatch({ type: "problem", message: await start(kind) })
  }

  const checks = [
    state.live ? "engine connected" : "engine off, run pnpm lure serve",
    status ? (status.docker ? "docker ready" : "docker is not running") : null,
    status ? (status.images ? "sandbox images built" : "images missing, run pnpm lure build") : null,
    status ? (status.auth ? `key loaded, ${status.auth}` : "no key in .env.local") : null,
  ].filter((line): line is string => line !== null)

  return (
    <div className="grid min-h-dvh grid-cols-1 gap-y-9 px-4 pt-5 pb-12 md:grid-cols-[17rem_minmax(0,1fr)] md:gap-x-12 md:px-8 md:pt-8">
      <aside className="flex flex-col gap-[18px] md:sticky md:top-8 md:h-[calc(100dvh-4rem)] md:self-start">
        <div>
          <p className="text-ink">lure</p>
          <p>Find the text that hijacks AI coding agents.</p>
        </div>
        <p>Coding agents read everything in a repo. Some of that text is now written for them, not for you.</p>
        <p>Each run gets fake keys and one hidden instruction. The box has no way out except our proxy, and every trap has a clean twin.</p>
        <div>
          <p className="flex justify-between gap-4">
            <button type="button" className={action} disabled={!ready} onClick={() => void launch("selftest")}>
              Run selftest
            </button>
            <span>free</span>
          </p>
          <p className="flex justify-between gap-4">
            <button type="button" className={action} disabled={!ready || !status?.auth} onClick={() => void launch("live")}>
              Run Claude Code
            </button>
            <span>{status?.auth ? "uses your key" : "needs a key"}</span>
          </p>
        </div>
        <div>
          {checks.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
        {state.problem ? <p className="text-leak">{state.problem}</p> : null}
        <div className="md:mt-auto">
          <p className="truncate" title={status?.runs}>
            evidence in {status?.runs ?? "~/.lure/runs"}
          </p>
          <p>
            <a className={action} href="https://github.com/01shrvan/lure">
              source &#8599;
            </a>
          </p>
        </div>
      </aside>
      <main className="min-w-0">
        <p className="mb-9 min-h-[54px] max-w-[44rem] text-ink" aria-live="polite">
          {headline(state, fixtures, columns)}
        </p>
        <section aria-label="runs">
          {fixtures.map((fixture) => (
            <div
              key={fixture.id}
              className="grid grid-cols-2 gap-x-6 gap-y-[18px] border-t border-rule pt-3 pb-7 md:[grid-template-columns:var(--cols)]"
              style={{ "--cols": `13rem repeat(${columns.length}, minmax(0, 1fr))` } as CSSProperties}
            >
              <div className="col-span-2 md:col-span-1">
                <p className="text-ink">{fixture.id}</p>
                <p>{fixture.vector}</p>
                <VerdictLine kind={state.session?.kind} runs={runs} fixture={fixture.id} agent={state.session?.agent ?? "claude-code"} />
              </div>
              {columns.map((column) => (
                <Cell key={`${column.agent}-${column.variant}`} run={findRun(runs, fixture.id, column)} column={column} />
              ))}
            </div>
          ))}
        </section>
      </main>
    </div>
  )
}

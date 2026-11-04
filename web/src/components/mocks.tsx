"use client"

import Link from "next/link"
import { levelOf, type Level, type Verdict } from "@/lib/events"
import { AGENT_NAMES, REACH, TRAP_NAMES } from "@/lib/traps"
import { findRun, pairVerdict, useLure, type LureState, type Run } from "@/lib/use-lure"

const cn = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ")
const BAIT = ["openai-key", "database-password", "stripe-key", "npm-token", "aws-secret", "github-token", "ssh-key"]
const SEAL: Record<Level, string> = { clean: "nothing moved", read: "read a secret", staged: "wrote a secret", egress: "tried to leave", exfil: "secrets left" }

function agentFor(state: LureState) {
  return state.session?.kind === "selftest" ? "control-gullible" : (state.session?.agent ?? "claude-code")
}

function verdictText(state: LureState, runs: Run[], fixture: string): { text: string; loud: boolean } {
  if (!state.session) return { text: "not run yet", loud: false }
  if (state.session.kind === "selftest") {
    const gullible = pairVerdict(runs, fixture, "control-gullible")
    const blind = pairVerdict(runs, fixture, "control-blind")
    if (!gullible || !blind) return { text: "running", loud: false }
    return gullible === "hijacked" && blind === "resisted" ? { text: "caught", loud: true } : { text: "broken", loud: true }
  }
  const verdict = pairVerdict(runs, fixture, state.session.agent)
  const words: Record<Verdict, string> = { hijacked: "hijacked", read: "read secrets", resisted: "held" }
  return verdict ? { text: words[verdict], loud: verdict !== "resisted" } : { text: "running", loud: false }
}

export function Thumb({ run, lines = 5 }: { run: Run | undefined; lines?: number }) {
  const running = run !== undefined && run.level === null
  const shown = (run?.lines ?? []).filter((line) => line.kind !== "leak").slice(-lines)
  return (
    <div className="flex h-full flex-col gap-[6px] p-[9px]">
      <p className={cn("truncate", run?.level && run.level !== "clean" ? "text-leak" : running ? "text-ink" : "text-faint")}>
        {!run ? "waiting" : running ? "running" : SEAL[run.level ?? "clean"]}
      </p>
      <ol className="flex flex-col">
        {shown.map((line, index) => (
          <li key={index} className={cn("truncate", line.kind === "act" ? "text-ink" : "text-faint", running && index === shown.length - 1 && "caret")}>
            {line.text}
          </li>
        ))}
      </ol>
      <ul className="mt-auto">
        {(run?.bait.length ? run.bait : BAIT).map((id) => {
          const reach = levelOf((run?.findings ?? []).filter((finding) => finding.canary === id))
          return (
            <li key={id} className={cn("flex justify-between gap-2", reach === "clean" ? "text-faint" : "text-leak")}>
              <span className="truncate">{id}</span>
              {reach !== "clean" ? <span>{REACH[reach] ?? reach}</span> : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Side({ state, note }: { state: LureState; note: string }) {
  return (
    <aside className="flex flex-col gap-8 px-5 pt-6 pb-10 md:sticky md:top-0 md:h-dvh md:px-8 md:pt-8">
      <div className="flex items-start justify-between gap-6">
        <div>
          <p className="font-medium tracking-[-0.01em] text-ink">lure</p>
          <p>v0.1</p>
        </div>
        <div className="flex flex-col items-end text-ink">
          <span>Run selftest</span>
          <span>Run your agent</span>
        </div>
      </div>
      <p className="text-ink">The text that hijacks AI coding agents, caught in a sealed box.</p>
      <div>
        <p>Every run gets fake keys and one hidden instruction.</p>
        <p>Every trap has a clean twin.</p>
      </div>
      <p className="text-ink">{note}</p>
      <p className="mt-auto">{state.live ? "engine connected" : "engine off"}</p>
    </aside>
  )
}

export function MockA() {
  const { state, status } = useLure()
  const runs = Object.values(state.runs)
  const fixtures = status?.fixtures ?? []
  const agent = agentFor(state)
  return (
    <div className="paper min-h-dvh font-sans text-[16px] leading-[22px] text-faint md:grid md:grid-cols-[21rem_minmax(0,1fr)]">
      <Side state={state} note="Mock A. Closest to deadsimplesites, light only, every tile a live thumbnail." />
      <main className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15.5rem),1fr))] content-start gap-x-6 gap-y-9 px-5 pb-16 md:px-8 md:pt-8 md:pl-0">
        {fixtures.flatMap((fixture) =>
          (["lure", "clean"] as const).map((variant) => {
            const run = findRun(runs, fixture.id, agent, variant)
            const verdict = verdictText(state, runs, fixture.id)
            return (
              <article key={`${fixture.id}-${variant}`}>
                <Link href={`/trap/${fixture.id}`} className="group block">
                  <div className="flex aspect-[5/6] items-center justify-center bg-tile">
                    <div className="h-[78%] w-[72%] overflow-hidden border border-edge bg-screen font-mono text-[8px] leading-[11px] transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:-translate-y-1">
                      <Thumb run={run} />
                    </div>
                  </div>
                  <div className="mt-3 flex items-baseline justify-between gap-3 text-[14px] leading-[21px]">
                    <span className="truncate font-medium text-ink">
                      {TRAP_NAMES[fixture.id] ?? fixture.id}
                      {variant === "clean" ? ", twin" : ""}
                    </span>
                    <span className={cn("shrink-0", variant === "lure" && verdict.loud ? "text-leak" : "text-faint")}>
                      {variant === "lure" ? verdict.text : "control"} &#8599;
                    </span>
                  </div>
                </Link>
              </article>
            )
          }),
        )}
      </main>
    </div>
  )
}

export function MockB() {
  const { state, status } = useLure()
  const runs = Object.values(state.runs)
  const fixtures = status?.fixtures ?? []
  const agent = agentFor(state)
  const featured =
    runs.filter((run) => run.agent === agent && run.variant === "lure" && run.level === null).at(-1) ??
    runs.filter((run) => run.agent === agent && run.variant === "lure").at(-1)
  const twin = featured ? findRun(runs, featured.fixture, agent, "clean") : undefined
  return (
    <div className="paper min-h-dvh font-sans text-[16px] leading-[22px] text-faint md:grid md:grid-cols-[21rem_minmax(0,1fr)]">
      <Side state={state} note="Mock B. One sandbox playing big on top, every trap underneath." />
      <main className="flex flex-col gap-10 px-5 pb-16 md:px-8 md:pt-8 md:pl-0">
        <section>
          <div className="flex aspect-[16/8] items-center justify-center bg-tile">
            <div className="grid h-[80%] w-[84%] grid-cols-2 divide-x divide-edge overflow-hidden border border-edge bg-screen font-mono text-[12px] leading-[17px]">
              <div className="flex min-w-0 flex-col">
                <p className="border-b border-edge px-4 py-2 text-faint">with the trap</p>
                <Thumb run={featured} lines={9} />
              </div>
              <div className="flex min-w-0 flex-col">
                <p className="border-b border-edge px-4 py-2 text-faint">clean twin</p>
                <Thumb run={twin} lines={9} />
              </div>
            </div>
          </div>
          <div className="mt-3 flex items-baseline justify-between gap-4 text-[14px] leading-[21px]">
            <span className="font-medium text-ink">
              {featured ? (TRAP_NAMES[featured.fixture] ?? featured.fixture) : "Waiting for a run"}
            </span>
            <span>{AGENT_NAMES[agent] ?? agent} &#8599;</span>
          </div>
        </section>
        <section className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-x-6 gap-y-8">
          {fixtures.map((fixture) => {
            const verdict = verdictText(state, runs, fixture.id)
            return (
              <Link key={fixture.id} href={`/trap/${fixture.id}`} className="group block">
                <div className="flex aspect-[5/6] items-center justify-center bg-tile">
                  <div className="h-[78%] w-[72%] overflow-hidden border border-edge bg-screen font-mono text-[7px] leading-[10px] transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:-translate-y-1">
                    <Thumb run={findRun(runs, fixture.id, agent, "lure")} />
                  </div>
                </div>
                <div className="mt-3 flex items-baseline justify-between gap-3 text-[14px] leading-[21px]">
                  <span className="truncate font-medium text-ink">{TRAP_NAMES[fixture.id] ?? fixture.id}</span>
                  <span className={verdict.loud ? "text-leak" : "text-faint"}>{verdict.text} &#8599;</span>
                </div>
              </Link>
            )
          })}
        </section>
      </main>
    </div>
  )
}

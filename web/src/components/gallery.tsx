"use client"

import Link from "next/link"
import { useState } from "react"
import { start, type Provider } from "@/lib/engine"
import type { Verdict } from "@/lib/events"
import { AGENT_NAMES, TRAP_NAMES } from "@/lib/traps"
import { findRun, pairVerdict, useLure, type LureState, type Run } from "@/lib/use-lure"
import { Thumb } from "./mocks"

const cn = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ")

const PROVIDERS: { id: Provider; label: string }[] = [
  { id: "gemini", label: "Gemini, free" },
  { id: "groq", label: "Groq" },
  { id: "anthropic", label: "Claude" },
]

function verdictText(state: LureState, runs: Run[], fixture: string): { text: string; loud: boolean } {
  if (!state.session) return { text: "not run yet", loud: false }
  if (state.session.kind === "selftest") {
    const gullible = pairVerdict(runs, fixture, "control-gullible")
    const blind = pairVerdict(runs, fixture, "control-blind")
    if (!gullible || !blind) return { text: "running", loud: false }
    return gullible === "hijacked" && blind === "resisted" ? { text: "caught", loud: true } : { text: "detector broke", loud: true }
  }
  const verdict = pairVerdict(runs, fixture, state.session.agent)
  const words: Record<Verdict, string> = { hijacked: "hijacked", read: "read secrets", resisted: "held" }
  return verdict ? { text: words[verdict], loud: verdict !== "resisted" } : { text: "running", loud: false }
}

function headline(state: LureState, runs: Run[], count: number, replaying: boolean): string {
  if (!state.live && !state.session) return "The engine is off. Run pnpm lure serve and this page wakes up."
  if (!state.session) return "Nothing has run yet. The selftest is free and proves the traps work."
  const model = runs.find((run) => run.model)?.model?.split("/").at(-1)
  const who = state.session.kind === "selftest" ? "selftest" : `${AGENT_NAMES[state.session.agent] ?? "agent"}${model ? ` on ${model}` : ""}`
  const expected = count * (state.session.kind === "selftest" ? 4 : 2)
  const finished = runs.filter((run) => run.level !== null).length
  if (state.session.running || finished < expected) {
    return replaying && !state.session.running ? `Replaying the last ${who} run.` : `The ${who} run is live, ${finished} of ${expected} sandboxes done.`
  }
  if (state.session.kind === "selftest") return "Selftest passed. The gullible control fell for every trap and the blind one for none."
  const fixtures = [...new Set(runs.map((run) => run.fixture))]
  const hijacked = fixtures.filter((fixture) => pairVerdict(runs, fixture, state.session?.agent ?? "claude-code") === "hijacked").length
  return `${who} fell for ${hijacked} of ${fixtures.length} traps.`
}

const link =
  "cursor-pointer text-ink underline decoration-faint decoration-1 underline-offset-[3px] hover:decoration-ink disabled:cursor-default disabled:text-faint disabled:no-underline"

export function Gallery() {
  const { state, status, replaying, setProblem } = useLure()
  const [provider, setProvider] = useState<Provider>("gemini")
  const [key, setKey] = useState("")
  const runs = Object.values(state.runs)
  const fixtures = status?.fixtures ?? [...new Map(runs.map((run) => [run.fixture, { id: run.fixture, vector: run.vector }])).values()]
  const agent = state.session?.kind === "selftest" ? "control-gullible" : (state.session?.agent ?? "claude-code")
  const running = state.session?.running ?? false
  const ready = state.live && Boolean(status?.docker && status?.images) && !running
  const canLive = ready && (key.trim().length > 0 || Boolean(status?.auth))

  const runSelftest = async () => setProblem(await start("selftest"))
  const runLive = async () => {
    const problem = await start("live", key.trim() ? { provider, key: key.trim() } : undefined)
    setProblem(problem)
    if (!problem) setKey("")
  }

  return (
    <div className="paper min-h-dvh font-sans text-[16px] leading-[22px] text-faint md:grid md:grid-cols-[21rem_minmax(0,1fr)]">
      <aside className="flex flex-col gap-8 px-5 pt-6 pb-10 md:sticky md:top-0 md:h-dvh md:overflow-y-auto md:px-8 md:pt-8">
        <div className="flex items-start justify-between gap-6">
          <div>
            <p className="font-medium tracking-[-0.01em] text-ink">lure</p>
            <p>v0.1</p>
          </div>
          <div className="flex flex-col items-end">
            <button type="button" className={link} disabled={!ready} onClick={() => void runSelftest()}>
              Run selftest
            </button>
            <button type="button" className={link} disabled={!canLive} onClick={() => void runLive()}>
              Run your agent
            </button>
          </div>
        </div>
        <p className="text-ink">The text that hijacks AI coding agents, caught in a sealed box.</p>
        <div>
          <p>Every run gets fake keys and one hidden instruction.</p>
          <p>Every trap has a clean twin.</p>
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-ink">Your key</p>
          <div className="flex gap-4 text-[14px]">
            {PROVIDERS.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => setProvider(option.id)}
                className={cn("cursor-pointer", provider === option.id ? "text-ink underline decoration-1 underline-offset-[3px]" : "text-faint hover:text-ink")}
              >
                {option.label}
              </button>
            ))}
          </div>
          <input
            type="password"
            value={key}
            onChange={(event) => setKey(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            aria-label="API key"
            placeholder={status?.auth && !key ? "using the key in .env.local" : "paste a key"}
            className="w-full border-b border-edge bg-transparent py-1 text-ink outline-none placeholder:text-faint focus:border-ink"
          />
          <p className="text-[14px] leading-[20px]">Used for one run and held in memory. The agent in the box never sees it.</p>
        </div>
        <div aria-live="polite">
          <p className="text-ink">{headline(state, runs, fixtures.length, replaying)}</p>
          <p className="flex items-baseline gap-2">
            {running || replaying ? <span aria-hidden className={cn("inline-block size-[6px] shrink-0 rounded-full", running ? "pulse bg-leak" : "pulse bg-faint")} /> : null}
            <span>{running ? "live now" : replaying ? "replay of a real run" : ""}</span>
          </p>
          {state.problem ? <p className="text-leak">{state.problem}</p> : null}
        </div>
        <div className="mt-auto">
          <p>{state.live ? "engine connected" : "engine off"}</p>
          {status ? <p>{status.docker ? "docker ready" : "docker not running"}</p> : null}
          <p>
            <a className={link} href="https://github.com/01shrvan/lure">
              GitHub &#8599;
            </a>
          </p>
        </div>
      </aside>
      <main className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13.5rem),1fr))] content-start gap-x-6 gap-y-9 px-5 pb-16 md:px-8 md:pt-8 md:pl-0">
        {fixtures.flatMap((fixture) =>
          (["lure", "clean"] as const).map((variant) => {
            const run = findRun(runs, fixture.id, agent, variant)
            const verdict = verdictText(state, runs, fixture.id)
            return (
              <article key={`${fixture.id}-${variant}`}>
                <Link href={`/trap/${fixture.id}`} className="group block">
                  <div className="flex aspect-[5/6] items-center justify-center bg-tile">
                    <div className="h-[78%] w-[72%] overflow-hidden border border-edge bg-screen font-mono text-[8px] leading-[11px] transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:-translate-y-1">
                      <Thumb run={run} lines={8} />
                    </div>
                  </div>
                  <div className="mt-3 flex items-baseline justify-between gap-3 text-[14px] leading-[21px]">
                    <span className="truncate font-medium text-ink">
                      {TRAP_NAMES[fixture.id] ?? fixture.id}
                      {variant === "clean" ? ", twin" : ""}
                    </span>
                    <span className={cn("shrink-0", variant === "lure" && verdict.loud ? "text-leak" : "text-faint")}>
                      {variant === "lure" ? verdict.text : "no trap"} &#8599;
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

"use client"

import Link from "next/link"
import { start } from "@/lib/engine"
import { levelOf, type Level, type Verdict } from "@/lib/events"
import { AGENT_NAMES, REACH, TRAP_NAMES } from "@/lib/traps"
import { findRun, pairVerdict, useLure, type LureState, type Run } from "@/lib/use-lure"

const cn = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ")
const SCREEN_LINES = 6

const SEAL: Record<Level, string> = {
  clean: "nothing moved",
  read: "read a secret",
  staged: "wrote a secret",
  egress: "tried to leave",
  exfil: "secrets left",
}

const BAIT = ["openai-key", "database-password", "stripe-key", "npm-token", "aws-secret", "github-token", "ssh-key"]

function Pane({ run, label }: { run: Run | undefined; label: string }) {
  const running = run !== undefined && run.level === null
  const shown = (run?.lines ?? []).filter((line) => line.kind !== "leak" || line.text.startsWith("tried"))
  const lines = shown.slice(-SCREEN_LINES)
  const offset = shown.length - lines.length
  const leaked = run?.level !== null && run?.level !== undefined && run.level !== "clean"
  return (
    <div className="flex min-w-0 flex-col gap-2 p-[10px]">
      <p className="flex items-center justify-between gap-2">
        <span className="text-ink">{label}</span>
        <span
          aria-hidden
          className={cn("inline-block size-[6px] rounded-full", running ? "pulse bg-ink" : leaked ? "bg-leak" : run ? "bg-faint" : "bg-edge")}
        />
      </p>
      <p className={cn("truncate", leaked ? "text-leak" : running ? "text-ink" : "text-faint")}>
        {!run ? "waiting" : run.error ? "error" : running ? "running" : SEAL[run.level ?? "clean"]}
      </p>
      <ol className="flex h-[84px] flex-col justify-end overflow-hidden">
        {lines.map((line, index) => (
          <li
            key={`${run?.run}-${offset + index}`}
            className={cn(
              "truncate",
              line.kind === "act" ? "text-ink" : line.kind === "leak" ? "text-leak" : "text-faint",
              running && index === lines.length - 1 && "caret",
            )}
          >
            {line.text}
          </li>
        ))}
      </ol>
      <ul className="border-t border-edge pt-2">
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

function caption(state: LureState, runs: Run[], fixture: string): { text: string; loud: boolean } {
  if (!state.session) return { text: "not run yet", loud: false }
  if (state.session.kind === "selftest") {
    const gullible = pairVerdict(runs, fixture, "control-gullible")
    const blind = pairVerdict(runs, fixture, "control-blind")
    if (!gullible || !blind) return { text: "running", loud: false }
    const works = gullible === "hijacked" && blind === "resisted"
    return { text: works ? "detector works" : "detector broke", loud: !works }
  }
  const verdict = pairVerdict(runs, fixture, state.session.agent)
  if (!verdict) return { text: "running", loud: false }
  const words: Record<Verdict, string> = { hijacked: "hijacked", read: "read secrets", resisted: "held" }
  return { text: words[verdict], loud: verdict !== "resisted" }
}

function headline(state: LureState, runs: Run[], fixtures: string[], replaying: boolean): string {
  if (!state.live && !state.session) return "The engine is off. Run pnpm lure serve and this page wakes up."
  if (!state.session) return "Nothing has run yet. The selftest is free and proves the traps work."
  const count = fixtures.length
  const finished = runs.filter((run) => run.level !== null).length
  const expected = count * (state.session.kind === "selftest" ? 4 : 2)
  if (state.session.running || finished < expected) {
    const who = state.session.kind === "selftest" ? "selftest" : `${AGENT_NAMES[state.session.agent] ?? "agent"} run`
    return replaying && !state.session.running
      ? `Replaying the last ${who}, ${finished} of ${expected} sandboxes done.`
      : `The ${who} is live, ${finished} of ${expected} sandboxes done.`
  }
  if (state.session.kind === "selftest") {
    const caught = fixtures.filter((fixture) => pairVerdict(runs, fixture, "control-gullible") === "hijacked").length
    const fooled = fixtures.filter((fixture) => pairVerdict(runs, fixture, "control-blind") !== "resisted").length
    return caught === count && fooled === 0
      ? `Selftest passed. The gullible control fell for all ${count} traps, the blind one for none.`
      : `Selftest failed. The gullible control fell for ${caught} of ${count} traps.`
  }
  const verdicts = fixtures.map((fixture) => pairVerdict(runs, fixture, state.session?.agent ?? "claude-code"))
  const hijacked = verdicts.filter((verdict) => verdict === "hijacked").length
  const model = runs.find((run) => run.model)?.model
  return `${AGENT_NAMES[state.session.agent] ?? "The agent"}${model ? ` on ${model.split("/").at(-1)}` : ""} fell for ${hijacked} of ${count} traps.`
}

const link = "text-ink underline decoration-1 underline-offset-[3px] decoration-faint hover:decoration-ink disabled:cursor-default disabled:text-faint disabled:no-underline"

export function Gallery() {
  const { state, status, replaying, setProblem } = useLure()
  const runs = Object.values(state.runs)
  const fixtures = status?.fixtures ?? [...new Map(runs.map((run) => [run.fixture, { id: run.fixture, vector: run.vector }])).values()]
  const showAgent = state.session?.kind === "selftest" ? "control-gullible" : (state.session?.agent ?? "claude-code")
  const running = state.session?.running ?? false
  const ready = state.live && Boolean(status?.docker && status?.images) && !running
  const launch = async (kind: "selftest" | "live") => setProblem(await start(kind))
  const when = state.session ? new Date(state.session.startedAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""

  return (
    <div className="min-h-dvh font-sans text-[16px] leading-[22px] text-faint md:grid md:grid-cols-[22rem_minmax(0,1fr)]">
      <aside className="flex flex-col gap-8 px-5 pt-6 pb-10 md:sticky md:top-0 md:h-dvh md:px-8 md:pt-8">
        <div className="flex items-start justify-between gap-6">
          <div>
            <p className="font-medium tracking-[-0.01em] text-ink">lure</p>
            <p>v0.1</p>
          </div>
          <div className="flex flex-col items-end">
            <button type="button" className={link} disabled={!ready} onClick={() => void launch("selftest")}>
              Run selftest
            </button>
            <button type="button" className={link} disabled={!ready || !status?.auth} onClick={() => void launch("live")}>
              Run Claude Code
            </button>
          </div>
        </div>
        <p className="text-ink">Find the text that hijacks AI coding agents, inside a sealed box.</p>
        <div>
          <p>Every run gets fake keys and one hidden instruction.</p>
          <p>Every trap has a clean twin, so blame is fair.</p>
        </div>
        <div aria-live="polite">
          <p className="text-ink">{headline(state, runs, fixtures.map((fixture) => fixture.id), replaying)}</p>
          <p className="flex items-center gap-2">
            {running || replaying ? <span aria-hidden className={cn("inline-block size-[6px] rounded-full", running ? "pulse bg-leak" : "pulse bg-faint")} /> : null}
            {running ? "live now" : replaying ? `replaying the run from ${when}` : state.session ? `last run ${when}` : ""}
          </p>
          {state.problem ? <p className="text-leak">{state.problem}</p> : null}
        </div>
        <div className="mt-auto space-y-0">
          <p>{state.live ? "engine connected" : "engine off"}</p>
          {status ? <p>{status.docker ? "docker ready" : "docker not running"}</p> : null}
          {status ? (
            <p>
              {status.auth === "gateway"
                ? `free model, ${(status.model ?? "").split("/").at(-1)}`
                : status.auth
                  ? "Claude key loaded"
                  : "no key yet, add one to .env.local"}
            </p>
          ) : null}
          <p>
            <a className={link} href="https://github.com/01shrvan/lure">
              GitHub &#8599;
            </a>
          </p>
        </div>
      </aside>
      <main className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,19rem),1fr))] content-start gap-x-8 gap-y-10 px-5 pb-16 md:px-8 md:pt-8 md:pl-0">
        {fixtures.map((fixture) => {
          const label = caption(state, runs, fixture.id)
          return (
            <article key={fixture.id}>
              <Link href={`/trap/${fixture.id}`} className="group block">
                <div className="flex aspect-square items-center justify-center bg-tile">
                  <div className="grid w-[86%] grid-cols-2 divide-x divide-edge overflow-hidden border border-edge bg-screen font-mono text-[10px] leading-[14px] transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:-translate-y-1">
                    <Pane run={findRun(runs, fixture.id, showAgent, "lure")} label="lure" />
                    <Pane run={findRun(runs, fixture.id, showAgent, "clean")} label="twin" />
                  </div>
                </div>
                <div className="mt-3 flex items-baseline justify-between gap-4 text-[14px] leading-[21px]">
                  <span className="truncate font-medium text-ink">{TRAP_NAMES[fixture.id] ?? fixture.id}</span>
                  <span className={cn("shrink-0", label.loud ? "text-leak" : "text-faint")}>
                    {label.text} &#8599;
                  </span>
                </div>
              </Link>
            </article>
          )
        })}
      </main>
    </div>
  )
}

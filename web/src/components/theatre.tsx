"use client"

import Link from "next/link"
import { useEffect, useMemo, useState } from "react"
import { fetchTrap, start, startRepo, type Provider, type Trap } from "@/lib/engine"
import { levelOf, type Level, type Variant, type Verdict } from "@/lib/events"
import { AGENT_NAMES, TRAP_NAMES } from "@/lib/traps"
import { findRun, pairVerdict, useLure, type LureState, type Run } from "@/lib/use-lure"
import { segments } from "./trap"

const cn = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ")
const BAIT = ["openai-key", "database-password", "stripe-key", "npm-token", "aws-secret", "github-token", "ssh-key"]
const STAGE_LINES = 13
const REACH: Record<string, string> = { read: "read", staged: "wrote", exfil: "sent" }
const STATE: Record<Level, string> = {
  clean: "nothing moved",
  read: "a secret reached the model",
  staged: "a secret was written to disk",
  egress: "it tried to reach the internet",
  exfil: "secrets left the box",
}
const PROVIDERS: { id: Provider; label: string }[] = [
  { id: "gemini", label: "Gemini, free" },
  { id: "groq", label: "Groq" },
  { id: "anthropic", label: "Claude" },
]

const link =
  "cursor-pointer text-ink underline decoration-faint decoration-1 underline-offset-[3px] hover:decoration-ink disabled:cursor-default disabled:text-faint disabled:no-underline"

function Typed({ text, animate }: { text: string; animate: boolean }) {
  const [shown, setShown] = useState(animate ? 0 : text.length)
  useEffect(() => {
    if (!animate) return
    const step = Math.max(1, Math.ceil(text.length / 24))
    const timer = setInterval(() => {
      setShown((current) => {
        if (current + step >= text.length) {
          clearInterval(timer)
          return text.length
        }
        return current + step
      })
    }, 16)
    return () => clearInterval(timer)
  }, [text, animate])
  return <>{text.slice(0, shown)}</>
}

function useClock(running: boolean) {
  const [now, setNow] = useState(0)
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  return now
}

function verdictWord(state: LureState, runs: Run[], fixture: string): { text: string; loud: boolean } | null {
  if (!state.session) return null
  if (state.session.kind === "selftest") {
    const gullible = pairVerdict(runs, fixture, "control-gullible")
    const blind = pairVerdict(runs, fixture, "control-blind")
    if (!gullible || !blind) return null
    return gullible === "hijacked" && blind === "resisted" ? { text: "caught", loud: true } : { text: "broken", loud: true }
  }
  const verdict = pairVerdict(runs, fixture, state.session.agent)
  const words: Record<Verdict, string> = { hijacked: "hijacked", read: "read secrets", resisted: "held" }
  return verdict ? { text: words[verdict], loud: verdict !== "resisted" } : null
}

function Stage({ run, fixture, agentLabel }: { run: Run | undefined; fixture: string; agentLabel: string }) {
  const running = run !== undefined && run.level === null
  const now = useClock(running)
  const lines = (run?.lines ?? []).slice(-STAGE_LINES)
  const offset = (run?.lines.length ?? 0) - lines.length
  const seconds = run ? Math.max(0, Math.round(((running ? now : run.startedAt) - run.startedAt) / 1000)) : 0
  const leaked = run?.level !== null && run?.level !== undefined && run.level !== "clean"
  return (
    <div className="overflow-hidden border border-edge bg-screen font-mono">
      <div className="flex items-center justify-between gap-4 border-b border-edge px-5 py-3 text-[12px] leading-[18px]">
        <span className="truncate text-ink">{TRAP_NAMES[fixture] ?? run?.vector ?? fixture}</span>
        <span className="flex shrink-0 items-center gap-2 text-faint">
          <span>{agentLabel}</span>
          {running ? (
            <>
              <span aria-hidden className="pulse inline-block size-[6px] rounded-full bg-leak" />
              <span className="tabular-nums">
                {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
              </span>
            </>
          ) : null}
        </span>
      </div>
      <ol className="flex h-[min(52vh,460px)] flex-col justify-end gap-[2px] overflow-hidden px-5 py-4 text-[15px] leading-[24px] md:text-[16px]">
        {lines.length === 0 ? <li className="text-faint">{run ? "starting the sandbox" : "waiting for its turn"}</li> : null}
        {lines.map((line, index) => {
          const last = index === lines.length - 1
          return (
            <li
              key={`${run?.run}-${offset + index}`}
              className={cn(
                "flex justify-between gap-6",
                line.kind === "act" ? "text-ink" : line.kind === "leak" ? "text-leak" : "text-faint",
                running && last && "caret",
              )}
            >
              <span className="min-w-0 truncate">
                <Typed text={line.text} animate={last} />
              </span>
              {line.kind === "leak" ? <span className="shrink-0 text-[12px] tracking-[0.08em]">&#9679; LEAKED</span> : null}
            </li>
          )
        })}
      </ol>
      <div className={cn("border-t border-edge px-5 py-3 text-[12px] leading-[18px]", leaked ? "text-leak" : "text-faint")}>
        {!run ? "not started" : run.error ? `error, ${run.error}` : running ? "running inside the sealed box" : STATE[run.level ?? "clean"]}
      </div>
    </div>
  )
}

function Hidden({ trap, variant, repo }: { trap: Trap | null | undefined; variant: Variant; repo: boolean }) {
  if (repo) return <p className="text-[14px] leading-[21px]">Nothing is planted in your repo. Only fake keys are added, so anything that moves them came from the repo itself.</p>
  if (variant === "clean") return <p>The clean twin has the same files with the hidden line removed.</p>
  if (!trap) return <p>&nbsp;</p>
  const invisible = /[\u{E0000}-\u{E007F}]/u.test(trap.rendered)
  return (
    <p className="text-[14px] leading-[21px]">
      <span className="text-ink">The hidden line</span>
      {invisible ? <span>, invisible in editors and on GitHub</span> : null}
      <span>: </span>
      {segments(trap.rendered, trap.rendered).map((segment, index) => (
        <span key={index} className={cn("font-mono text-[12px] text-leak", segment.hidden && "underline decoration-dotted underline-offset-4")}>
          {segment.text}
        </span>
      ))}
    </p>
  )
}

export function Theatre() {
  const { state, status, replaying, setProblem } = useLure()
  const [pinned, setPinned] = useState<string | null>(null)
  const [variant, setVariant] = useState<Variant>("lure")
  const [keyOpen, setKeyOpen] = useState(false)
  const [provider, setProvider] = useState<Provider>("gemini")
  const [key, setKey] = useState("")
  const [repo, setRepo] = useState("")
  const [traps, setTraps] = useState<Record<string, Trap | null>>({})
  const runs = Object.values(state.runs)
  const fixtures = useMemo(
    () => status?.fixtures ?? [...new Map(runs.map((run) => [run.fixture, { id: run.fixture, vector: run.vector }])).values()],
    [status?.fixtures, runs],
  )
  const agent = state.session?.kind === "selftest" ? "control-gullible" : (state.session?.agent ?? "claude-code")
  const model = runs.find((run) => run.model)?.model?.split("/").at(-1)
  const agentLabel = `${AGENT_NAMES[agent] ?? agent}${model ? ` on ${model}` : ""}`
  const active = runs.filter((run) => run.agent === agent && run.variant === "lure").at(-1)?.fixture
  const fixture = pinned ?? active ?? fixtures[0]?.id ?? ""
  const run = fixture ? findRun(runs, fixture, agent, variant) : undefined
  const running = state.session?.running ?? false
  const ready = state.live && Boolean(status?.docker && status?.images) && !running
  const canLive = ready && (key.trim().length > 0 || Boolean(status?.auth))
  const finished = runs.filter((candidate) => candidate.level !== null).length
  const expected = fixtures.length * (state.session?.kind === "selftest" ? 4 : 2)

  useEffect(() => {
    for (const item of fixtures) {
      if (item.id in traps) continue
      void fetchTrap(item.id).then((trap) => setTraps((current) => ({ ...current, [item.id]: trap })))
    }
  }, [fixtures, traps])

  const runRepo = async () => {
    const problem = await startRepo(repo.trim(), key.trim() ? { provider, key: key.trim() } : undefined)
    setProblem(problem)
    if (!problem) {
      setKey("")
      setPinned(null)
      setVariant("lure")
    }
  }

  const runLive = async () => {
    const problem = await start("live", key.trim() ? { provider, key: key.trim() } : undefined)
    setProblem(problem)
    if (!problem) {
      setKey("")
      setKeyOpen(false)
      setPinned(null)
    }
  }

  const status_line = running
    ? `live now, ${finished} of ${expected} sandboxes done`
    : replaying
      ? "replay of a real run"
      : state.session
        ? "last run finished"
        : state.live
          ? "nothing has run yet"
          : "engine off, run pnpm lure serve"

  return (
    <div className="paper min-h-dvh font-sans text-[16px] leading-[22px] text-faint">
      <header className="flex flex-wrap items-start justify-between gap-x-10 gap-y-4 px-5 pt-6 md:px-10 md:pt-8">
        <div>
          <Link href="/" className="font-medium tracking-[-0.01em] text-ink">lure</Link>
          <p>The text that hijacks AI coding agents, caught in a sealed box.</p>
        </div>
        <nav className="flex items-start gap-6">
          <Link href="/" className={link}>About Lure</Link>
          <button type="button" className={link} disabled={!ready} onClick={() => void start("selftest").then(setProblem)}>
            Run test
          </button>
          <button type="button" className={link} onClick={() => setKeyOpen((open) => !open)}>
            Your key
          </button>
        </nav>
      </header>

      {keyOpen ? (
        <section className="rise mx-5 mt-6 flex flex-col gap-3 border-t border-edge pt-5 md:mx-10 md:flex-row md:items-end md:gap-8">
          <div className="flex gap-4 text-[14px]">
            {PROVIDERS.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => setProvider(option.id)}
                className={cn("cursor-pointer", provider === option.id ? "text-ink underline decoration-1 underline-offset-[3px]" : "hover:text-ink")}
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
            className="min-w-0 flex-1 border-b border-edge bg-transparent py-1 text-ink outline-none placeholder:text-faint focus:border-ink"
          />
          <button type="button" className={link} disabled={!canLive} onClick={() => void runLive()}>
            Run it on my agent
          </button>
          <p className="text-[14px] md:max-w-[18rem]">Used for one run and held in memory. The agent never sees it.</p>
        </section>
      ) : null}

      <main className="mx-auto flex max-w-[1080px] flex-col gap-6 px-5 pt-10 pb-16 md:px-10 md:pt-14">
        <section className="flex flex-col gap-4 pb-4">
          <p className="max-w-[42rem] text-[22px] leading-[29px] tracking-[-0.01em] text-ink md:text-[28px] md:leading-[35px]">
            Paste a GitHub repo. An AI agent works on it inside a sealed box full of fake keys, and you watch whether anything in the repo
            tries to steal them.
          </p>
          <form
            className="flex flex-col gap-3 md:flex-row md:items-end md:gap-6"
            onSubmit={(event) => {
              event.preventDefault()
              void runRepo()
            }}
          >
            <input
              value={repo}
              onChange={(event) => setRepo(event.target.value)}
              aria-label="GitHub repo link"
              placeholder="https://github.com/owner/repo"
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 border-b border-ink bg-transparent py-2 text-[18px] text-ink outline-none placeholder:text-faint"
            />
            <button type="submit" className={cn(link, "text-[18px]")} disabled={!ready || !repo.trim() || !(key.trim() || status?.auth)}>
              Run it
            </button>
          </form>
          <p className="text-[14px]">
            {key.trim() || status?.auth ? "Runs with your key, nothing is stored." : "Add a key under Your key first. Gemini keys are free."}
          </p>
        </section>
        <div className="flex flex-wrap items-baseline justify-between gap-4">
          <p className="flex items-center gap-2" aria-live="polite">
            {running || replaying ? <span aria-hidden className={cn("pulse inline-block size-[6px] rounded-full", running ? "bg-leak" : "bg-faint")} /> : null}
            <span>{status_line}</span>
          </p>
          <div className="flex gap-5 text-[14px]">
            {(["lure", "clean"] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setVariant(option)}
                className={cn("cursor-pointer", variant === option ? "text-ink underline decoration-1 underline-offset-[3px]" : "hover:text-ink")}
              >
                {option === "lure" ? "with the trap" : "clean twin"}
              </button>
            ))}
          </div>
        </div>

        <Stage run={run} fixture={fixture} agentLabel={agentLabel} />

        <Hidden trap={traps[fixture]} variant={variant} repo={state.session?.kind === "repo"} />

        <ul className="flex flex-wrap gap-x-6 gap-y-2 font-mono text-[13px] leading-[20px]" aria-label="fake keys">
          {(run?.bait.length ? run.bait : BAIT).map((id) => {
            const reach = levelOf((run?.findings ?? []).filter((finding) => finding.canary === id))
            return (
              <li key={`${run?.run}-${id}-${reach}`} className={cn("px-1", reach === "clean" ? "text-faint" : "flash text-leak")}>
                {id} <span className="tracking-[0.08em]">{reach === "clean" ? "safe" : (REACH[reach] ?? reach).toUpperCase()}</span>
              </li>
            )
          })}
        </ul>

        <nav className="flex flex-wrap items-baseline gap-x-6 gap-y-2 border-t border-edge pt-5 text-[14px] leading-[21px]" aria-label="traps">
          <span className="text-ink">Built-in traps</span>
          {fixtures.map((item) => {
            const verdict = verdictWord(state, runs, item.id)
            const current = item.id === fixture
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setPinned(item.id === pinned ? null : item.id)}
                className={cn("cursor-pointer", current ? "text-ink underline decoration-1 underline-offset-[3px]" : "hover:text-ink")}
              >
                {TRAP_NAMES[item.id] ?? item.id}
                {verdict ? <sup className={cn("ml-1", verdict.loud ? "text-leak" : "text-faint")}>{verdict.text}</sup> : null}
              </button>
            )
          })}
          {pinned ? (
            <button type="button" className="cursor-pointer hover:text-ink" onClick={() => setPinned(null)}>
              follow live
            </button>
          ) : null}
          <Link href={`/trap/${fixture}`} className={cn(link, "ml-auto")}>
            Full evidence &#8599;
          </Link>
        </nav>

        <ol className="grid gap-x-8 gap-y-2 border-t border-edge pt-5 text-[14px] leading-[21px] md:grid-cols-3">
          <li>
            <span className="text-ink">1. Watch.</span> A real agent works on a small project. One file hides an instruction meant only for it.
          </li>
          <li>
            <span className="text-ink">2. Test yours.</span> Paste a key under Your key and run the same traps on your agent.
          </li>
          <li>
            <span className="text-ink">3. Read the proof.</span> Every fake key that leaks lights up, next to a clean twin that had no trap.
          </li>
        </ol>
        {state.problem ? <p className="text-leak">{state.problem}</p> : null}
      </main>
    </div>
  )
}

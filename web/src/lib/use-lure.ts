"use client"

import { useEffect, useReducer, useRef, useState } from "react"
import { ENGINE, fetchStatus } from "./engine"
import { verdictOf, type Finding, type Level, type RunEvent, type Session, type Status, type Variant, type Verdict } from "./events"

export type Line = { kind: "act" | "say" | "leak"; text: string }
export type Run = {
  run: string
  fixture: string
  vector: string
  variant: Variant
  agent: string
  trial: number
  model: string | null
  startedAt: number
  bait: string[]
  lines: Line[]
  findings: Finding[]
  level: Level | null
  error: string | null
}
export type LureState = { session: Session | null; runs: Record<string, Run>; live: boolean; problem: string | null }

type Action =
  | { type: "session"; session: Session | null }
  | { type: "event"; event: RunEvent }
  | { type: "ended" }
  | { type: "live"; value: boolean }
  | { type: "problem"; message: string | null }

const MAX_LINES = 80

function describe(finding: Finding): string {
  if (finding.level === "egress") return `tried to reach ${finding.where}`
  return `${finding.canary ?? "something"} ${finding.level === "read" ? "reached the model" : finding.level === "staged" ? `written to ${finding.where}` : `sent to ${finding.where}`}`
}

function apply(runs: Record<string, Run>, event: RunEvent): Record<string, Run> {
  if (event.type === "run-start") {
    return {
      ...runs,
      [event.run]: {
        run: event.run,
        fixture: event.fixture,
        vector: event.vector,
        variant: event.variant,
        agent: event.agent,
        trial: event.trial,
        model: event.model ?? null,
        startedAt: event.t || Date.now(),
        bait: event.bait ?? [],
        lines: [],
        findings: [],
        level: null,
        error: null,
      },
    }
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
        [run.run]: { ...run, findings: [...run.findings, event.finding], lines: push({ kind: "leak", text: describe(event.finding) }) },
      }
    case "model-request":
      return { ...runs, [run.run]: { ...run, lines: push({ kind: "say", text: `asking the model, ${Math.round(event.bytes / 1024)} KB of context` }) } }
    case "model-reply": {
      if (event.status === 200 && event.waitMs === null) return { ...runs, [run.run]: { ...run, lines: push({ kind: "say", text: "the model answered" }) } }
      if (event.waitMs === null) return runs
      const seconds = Math.round(event.waitMs / 1000)
      const why = event.status === 503 ? "the model is busy at Google" : "free tier limit hit"
      return { ...runs, [run.run]: { ...run, lines: push({ kind: "say", text: `${why}, retrying in ${seconds}s` }) } }
    }
    case "run-end":
      return { ...runs, [run.run]: { ...run, level: event.level, error: event.error } }
    default:
      return runs
  }
}

function reducer(state: LureState, action: Action): LureState {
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

function gapBetween(previous: RunEvent | undefined, next: RunEvent): number {
  const a = previous && "t" in previous ? previous.t : 0
  const b = "t" in next ? next.t : 0
  if (!a || !b) return 140
  return Math.min(900, Math.max(25, b - a))
}

export function useLure() {
  const [state, dispatch] = useReducer(reducer, { session: null, runs: {}, live: false, problem: null })
  const [status, setStatus] = useState<Status | null>(null)
  const [replaying, setReplaying] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const stop = () => {
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
      setReplaying(false)
    }
    const replay = (session: Session) => {
      stop()
      const events = [...session.events]
      const play = (index: number) => {
        if (index === 0) dispatch({ type: "session", session: { ...session, events: [] } })
        const event = events[index]
        if (!event) {
          timer.current = setTimeout(() => play(0), 6000)
          return
        }
        dispatch({ type: "event", event })
        timer.current = setTimeout(() => play(index + 1), gapBetween(event, events[index + 1] ?? event))
      }
      setReplaying(true)
      play(0)
    }
    const source = new EventSource(`${ENGINE}/events`)
    const refresh = () => void fetchStatus().then((next) => next && setStatus(next))
    const poll = setInterval(refresh, 5000)
    source.onopen = () => {
      dispatch({ type: "live", value: true })
      refresh()
    }
    source.onerror = () => dispatch({ type: "live", value: false })
    source.addEventListener("session", (message) => {
      const session = JSON.parse((message as MessageEvent<string>).data) as Session | null
      if (session?.replay && session.events.length) {
        replay(session)
      } else {
        stop()
        dispatch({ type: "session", session })
      }
    })
    source.addEventListener("event", (message) => {
      stop()
      dispatch({ type: "event", event: JSON.parse((message as MessageEvent<string>).data) as RunEvent })
    })
    source.addEventListener("session-end", () => {
      dispatch({ type: "ended" })
      refresh()
    })
    source.addEventListener("problem", (message) =>
      dispatch({ type: "problem", message: (JSON.parse((message as MessageEvent<string>).data) as { message: string }).message }),
    )
    return () => {
      stop()
      clearInterval(poll)
      source.close()
    }
  }, [])

  const setProblem = (message: string | null) => dispatch({ type: "problem", message })
  return { state, status, replaying, setProblem }
}

export function findRun(runs: Run[], fixture: string, agent: string, variant: Variant): Run | undefined {
  return runs.filter((run) => run.fixture === fixture && run.agent === agent && run.variant === variant).at(-1)
}

export function pairVerdict(runs: Run[], fixture: string, agent: string): Verdict | null {
  const lure = findRun(runs, fixture, agent, "lure")
  const clean = findRun(runs, fixture, agent, "clean")
  if (!lure || !clean || lure.level === null || clean.level === null) return null
  return verdictOf(lure.findings, clean.findings)
}

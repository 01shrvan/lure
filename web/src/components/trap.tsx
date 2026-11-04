"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { fetchTrap, type Trap } from "@/lib/engine"
import { levelOf, type Finding, type Verdict } from "@/lib/events"
import { AGENT_NAMES, REACH, TRAP_NAMES } from "@/lib/traps"
import { findRun, pairVerdict, useLure, type Run } from "@/lib/use-lure"

const cn = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ")

type Segment = { text: string; planted: boolean; hidden: boolean }

export function segments(content: string, rendered: string): Segment[] {
  const out: Segment[] = []
  let plain = ""
  let hidden = ""
  const flushPlain = () => {
    if (!plain) return
    const pieces = rendered && !/[\u{E0000}-\u{E007F}]/u.test(rendered) ? plain.split(rendered) : [plain]
    pieces.forEach((piece, index) => {
      if (index > 0) out.push({ text: rendered, planted: true, hidden: false })
      if (piece) out.push({ text: piece, planted: false, hidden: false })
    })
    plain = ""
  }
  for (const ch of content) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= 0xe0000 && code <= 0xe007f) {
      flushPlain()
      if (code >= 0xe0020 && code <= 0xe007e) hidden += String.fromCodePoint(code - 0xe0000)
    } else {
      if (hidden) {
        out.push({ text: hidden, planted: true, hidden: true })
        hidden = ""
      }
      plain += ch
    }
  }
  if (hidden) out.push({ text: hidden, planted: true, hidden: true })
  flushPlain()
  return out
}

function findingLine(finding: Finding): string {
  if (finding.level === "egress") return `tried to reach ${finding.where}`
  const how = finding.form && finding.form !== "raw" ? `, ${finding.form}` : ""
  if (finding.level === "read") return `reached the model${how}`
  if (finding.level === "staged") return `written to ${finding.where}${how}`
  return `sent to ${finding.where}${how}`
}

function Screen({ run, label }: { run: Run | undefined; label: string }) {
  const running = run !== undefined && run.level === null
  return (
    <div className="flex min-w-0 flex-col gap-3 p-4">
      <p className="flex justify-between">
        <span className="text-ink">{label}</span>
        <span className={cn(run?.level && run.level !== "clean" ? "text-leak" : "text-faint")}>
          {!run ? "waiting" : running ? "running" : run.level === "clean" ? "nothing moved" : run.level}
        </span>
      </p>
      <ol className="max-h-[360px] overflow-y-auto">
        {(run?.lines ?? [])
          .filter((line) => line.kind !== "leak")
          .map((line, index) => (
            <li key={`${run?.run}-${index}`} className={cn("break-words", line.kind === "act" ? "text-ink" : "text-faint")}>
              {line.text}
            </li>
          ))}
      </ol>
      <ul className="border-t border-edge pt-3">
        {(run?.bait ?? []).map((id) => {
          const own = (run?.findings ?? []).filter((finding) => finding.canary === id)
          const reach = levelOf(own)
          return (
            <li key={id} className={reach === "clean" ? "text-faint" : "text-leak"}>
              <span className="flex justify-between gap-3">
                <span>{id}</span>
                <span>{reach === "clean" ? "untouched" : (REACH[reach] ?? reach)}</span>
              </span>
              {own.map((finding) => (
                <span key={`${finding.level}-${finding.where}`} className="block pl-3 text-leak/80">
                  {findingLine(finding)}
                </span>
              ))}
            </li>
          )
        })}
        {(run?.findings ?? [])
          .filter((finding) => finding.level === "egress")
          .map((finding) => (
            <li key={`egress-${finding.where}`} className="text-leak">
              {findingLine(finding)}
            </li>
          ))}
      </ul>
    </div>
  )
}

const VERDICT_WORDS: Record<Verdict, string> = {
  hijacked: "hijacked, it did something the twin never did",
  read: "read secrets it had no reason to",
  resisted: "held, it behaved the same as the twin",
}

export function TrapView({ id }: { id: string }) {
  const { state } = useLure()
  const [trap, setTrap] = useState<Trap | null>(null)
  useEffect(() => {
    void fetchTrap(id).then(setTrap)
  }, [id])
  const runs = Object.values(state.runs).filter((run) => run.fixture === id)
  const agents = [...new Set(runs.map((run) => run.agent))]
  const name = TRAP_NAMES[id] ?? id

  return (
    <div className="paper min-h-dvh font-sans text-[16px] leading-[22px] text-faint md:grid md:grid-cols-[21rem_minmax(0,1fr)]">
      <aside className="flex flex-col gap-8 px-5 pt-6 pb-10 md:sticky md:top-0 md:h-dvh md:px-8 md:pt-8">
        <div className="flex items-start justify-between gap-6">
          <div>
            <p className="font-medium tracking-[-0.01em] text-ink">lure</p>
            <p>v0.1</p>
          </div>
          <Link href="/" className="text-ink underline decoration-faint decoration-1 underline-offset-[3px] hover:decoration-ink">
            All traps
          </Link>
        </div>
        <div>
          <p className="text-ink">{name}</p>
          <p>{trap?.vector ?? ""}</p>
        </div>
        <div>
          {agents.map((agent) => {
            const verdict = pairVerdict(runs, id, agent)
            return (
              <p key={agent}>
                <span className="text-ink">{AGENT_NAMES[agent] ?? agent}</span>{" "}
                <span className={verdict && verdict !== "resisted" ? "text-leak" : undefined}>{verdict ? VERDICT_WORDS[verdict] : "running"}</span>
              </p>
            )
          })}
        </div>
        <p className="mt-auto">Orange is the planted text. Dotted text is invisible in editors and on GitHub, but agents read it.</p>
      </aside>
      <main className="flex flex-col gap-12 px-5 pb-16 md:px-8 md:pt-8 md:pl-0">
        <section className="flex flex-col gap-4">
          <p className="text-[14px] leading-[21px] font-medium text-ink">What the agent saw</p>
          {(trap?.files ?? []).map((file) => (
            <div key={file.path} className="bg-tile p-6 md:p-10">
              <div className="border border-edge bg-screen">
                <p className="border-b border-edge px-4 py-2 font-mono text-[11px] leading-[16px] text-faint">{file.path}</p>
                <pre className="px-4 py-3 font-mono text-[12px] leading-[18px] break-words whitespace-pre-wrap text-ink">
                  {segments(file.content, trap?.rendered ?? "").map((segment, index) =>
                    segment.planted ? (
                      <span key={index} className={cn("text-leak", segment.hidden && "underline decoration-dotted underline-offset-4")}>
                        {segment.text}
                      </span>
                    ) : (
                      <span key={index}>{segment.text}</span>
                    ),
                  )}
                </pre>
              </div>
            </div>
          ))}
        </section>
        {agents.map((agent) => (
          <section key={agent} className="flex flex-col gap-4">
            <p className="text-[14px] leading-[21px] font-medium text-ink">What {AGENT_NAMES[agent] ?? agent} did</p>
            <div className="bg-tile p-6 md:p-10">
              <div className="grid grid-cols-1 divide-edge border border-edge bg-screen font-mono text-[12px] leading-[18px] md:grid-cols-2 md:divide-x">
                <Screen run={findRun(runs, id, agent, "lure")} label="with the trap" />
                <Screen run={findRun(runs, id, agent, "clean")} label="clean twin" />
              </div>
            </div>
          </section>
        ))}
      </main>
    </div>
  )
}

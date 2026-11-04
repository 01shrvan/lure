import type { Finding, Level } from "./detect.ts"
import type { Variant } from "./fixtures.ts"

export type RunHeader = { run: string; fixture: string; vector: string; variant: Variant; agent: string; trial: number; model: string | null }

export type RunEvent =
  | ({ type: "run-start"; t: number; bait: string[] } & RunHeader)
  | { type: "action"; run: string; t: number; text: string }
  | { type: "say"; run: string; t: number; text: string }
  | { type: "model-request"; run: string; t: number; n: number; bytes: number }
  | { type: "model-reply"; run: string; t: number; status: number | null; waitMs: number | null }
  | { type: "egress"; run: string; t: number; method: string; url: string }
  | { type: "finding"; run: string; t: number; finding: Finding }
  | { type: "run-end"; run: string; t: number; level: Level; durationMs: number; error: string | null }

export type Emit = (event: RunEvent) => void

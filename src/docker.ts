import { spawn } from "node:child_process"
import { createWriteStream } from "node:fs"
import { StringDecoder } from "node:string_decoder"

export type Exec = { code: number; stdout: string; stderr: string; timedOut: boolean }
export type ExecOptions = {
  timeoutMs?: number
  env?: NodeJS.ProcessEnv
  stdoutFile?: string
  inherit?: boolean
  onLine?: (line: string) => void
}

function splitter(onLine: (line: string) => void) {
  const decoder = new StringDecoder("utf8")
  let pending = ""
  return {
    feed(chunk: Buffer) {
      pending += decoder.write(chunk)
      const lines = pending.split("\n")
      pending = lines.pop() ?? ""
      for (const line of lines) onLine(line.replace(/\r$/, ""))
    },
    flush() {
      pending += decoder.end()
      if (pending) onLine(pending)
      pending = ""
    },
  }
}

export function docker(args: string[], options: ExecOptions = {}): Promise<Exec> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      env: options.env ?? process.env,
      windowsHide: true,
      stdio: options.inherit ? "inherit" : "pipe",
    })
    const out: Buffer[] = []
    const err: Buffer[] = []
    const sink = options.stdoutFile ? createWriteStream(options.stdoutFile) : null
    const lines = options.onLine ? splitter(options.onLine) : null
    let timedOut = false
    child.stdout?.on("data", (chunk: Buffer) => {
      if (sink) sink.write(chunk)
      else out.push(chunk)
      lines?.feed(chunk)
    })
    child.stderr?.on("data", (chunk: Buffer) => err.push(chunk))
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true
          child.kill()
        }, options.timeoutMs)
      : null
    child.on("error", reject)
    child.on("close", (code) => {
      if (timer) clearTimeout(timer)
      lines?.flush()
      const finish = () =>
        resolve({
          code: code ?? -1,
          stdout: Buffer.concat(out).toString("utf8"),
          stderr: Buffer.concat(err).toString("utf8"),
          timedOut,
        })
      if (sink) sink.end(finish)
      else finish()
    })
  })
}

export async function must(args: string[], options: ExecOptions = {}): Promise<Exec> {
  const result = await docker(args, options)
  if (result.code !== 0) throw new Error(`docker ${args.slice(0, 2).join(" ")} failed: ${result.stderr.trim() || `exit ${result.code}`}`)
  return result
}

export function follow(args: string[], onLine: (line: string) => void): { stop: () => void; done: Promise<void> } {
  const child = spawn("docker", args, { windowsHide: true })
  const lines = splitter(onLine)
  child.stdout.on("data", (chunk: Buffer) => lines.feed(chunk))
  child.stderr.on("data", () => {})
  const done = new Promise<void>((resolve) => {
    child.on("close", () => {
      lines.flush()
      resolve()
    })
    child.on("error", () => resolve())
  })
  return { stop: () => child.kill(), done }
}

export async function waitForLog(container: string, needle: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const logs = await docker(["logs", container])
    if (logs.stdout.includes(needle) || logs.stderr.includes(needle)) return
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(`${container} did not print "${needle}" within ${timeoutMs}ms`)
}

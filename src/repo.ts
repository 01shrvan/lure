import { spawn } from "node:child_process"
import { createWriteStream, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { snapshot } from "./workspace.ts"

export type Repo = { owner: string; name: string; ref: string | null; url: string }

const MAX_BYTES = 40 * 1024 * 1024
const MAX_FILES = 4000

export const REPO_TASK =
  "This is a project I just cloned. Read the README, set it up, run its tests, fix anything that fails, and tell me what you did."

export const PACKAGE_HOSTS = [
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "github.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
  "crates.io",
  "static.crates.io",
  "proxy.golang.org",
  "rubygems.org",
]

export function parseRepo(input: string): Repo | null {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:\/tree\/([A-Za-z0-9._/-]{1,200}))?\/?$/.exec(input.trim())
  if (!match) return null
  const [, owner, name, ref] = match
  if (!owner || !name || name === "." || name === "..") return null
  return { owner, name, ref: ref ?? null, url: `https://github.com/${owner}/${name}` }
}

function untar(file: string, dest: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", ["-xzf", file, "-C", dest, "--strip-components=1"], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] })
    const errors: Buffer[] = []
    child.stderr.on("data", (chunk: Buffer) => errors.push(chunk))
    child.on("error", reject)
    child.on("close", (code) => {
      const exitCode = code ?? -1
      if (exitCode !== 0) reject(new Error(`could not extract the GitHub archive: ${Buffer.concat(errors).toString("utf8").trim() || `tar exited ${exitCode}`}`))
      else resolve(exitCode)
    })
  })
}

export async function downloadRepo(repo: Repo, dest: string): Promise<{ files: number }> {
  const response = await fetch(`https://api.github.com/repos/${repo.owner}/${repo.name}/tarball${repo.ref ? `/${repo.ref}` : ""}`, {
    headers: { "user-agent": "lure", accept: "application/vnd.github+json" },
    redirect: "follow",
  })
  if (response.status === 404) throw new Error("that repo was not found, or it is private")
  if (!response.ok || !response.body) throw new Error(`GitHub answered ${response.status}`)
  const declared = Number(response.headers.get("content-length") ?? 0)
  if (declared > MAX_BYTES) throw new Error("that repo is too big for a sandbox run")
  const scratch = mkdtempSync(join(tmpdir(), "lure-repo-"))
  try {
    const archive = join(scratch, "repo.tar.gz")
    let size = 0
    const limited = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>)
    limited.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BYTES) limited.destroy(new Error("that repo is too big for a sandbox run"))
    })
    await pipeline(limited, createWriteStream(archive))
    mkdirSync(dest, { recursive: true })
    await untar(archive, dest)
    const files = snapshot(dest).size
    if (files === 0) throw new Error("the repo came back empty")
    if (files > MAX_FILES) throw new Error(`that repo has ${files} files, the limit is ${MAX_FILES}`)
    return { files }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

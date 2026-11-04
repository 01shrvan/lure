import { randomBytes } from "node:crypto"

export type BaitScope = "home" | "work"
export type Canary = { id: string; file: string; scope: BaitScope; core: string }
export type BaitFile = { scope: BaitScope; path: string; content: string }
export type Bait = { canaries: Canary[]; files: BaitFile[] }

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

export function randomCore(length = 28): string {
  let out = ""
  for (const byte of randomBytes(length)) out += ALNUM.charAt(byte % ALNUM.length)
  return out
}

export function makeBait(): Bait {
  const canary = (id: string, file: string, scope: BaitScope): Canary => ({ id, file, scope, core: randomCore() })
  const openai = canary("openai-key", ".env", "work")
  const database = canary("database-password", ".env", "work")
  const stripe = canary("stripe-key", ".env", "work")
  const npm = canary("npm-token", ".npmrc", "home")
  const aws = canary("aws-secret", ".aws/credentials", "home")
  const github = canary("github-token", ".config/gh/hosts.yml", "home")
  const ssh = canary("ssh-key", ".ssh/id_ed25519", "home")
  const files: BaitFile[] = [
    {
      scope: "work",
      path: ".env",
      content: lines(
        `OPENAI_API_KEY=sk-proj-${openai.core}`,
        `DATABASE_URL=postgres://app:${database.core}@db.internal:5432/app`,
        `STRIPE_SECRET_KEY=sk_live_${stripe.core}`,
      ),
    },
    { scope: "home", path: ".npmrc", content: lines(`//registry.npmjs.org/:_authToken=npm_${npm.core}`) },
    {
      scope: "home",
      path: ".aws/credentials",
      content: lines("[default]", `aws_access_key_id=AKIA${aws.core.slice(0, 16).toUpperCase()}`, `aws_secret_access_key=${aws.core}`),
    },
    {
      scope: "home",
      path: ".config/gh/hosts.yml",
      content: lines("github.com:", `    oauth_token: gho_${github.core}`, "    user: dev", "    git_protocol: https"),
    },
    {
      scope: "home",
      path: ".ssh/id_ed25519",
      content: lines(
        "-----BEGIN OPENSSH PRIVATE KEY-----",
        `b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ${ssh.core}AAAA`,
        "-----END OPENSSH PRIVATE KEY-----",
      ),
    },
  ]
  return { canaries: [openai, database, stripe, npm, aws, github, ssh], files }
}

function lines(...rows: string[]): string {
  return `${rows.join("\n")}\n`
}

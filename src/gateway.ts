import { randomBytes } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { GatewayAuth } from "./agents.ts"
import { docker, must, waitForLog } from "./docker.ts"

export const GATEWAY_IMAGE = "ghcr.io/berriai/litellm:main-stable"
export const GATEWAY_NETWORK = "lure-upstream"
export const GATEWAY_NAME = "lure-gateway"

export type Gateway = { url: string; key: string; network: string }

export function gatewayConfig(auth: GatewayAuth): string {
  return [
    "model_list:",
    `  - model_name: ${auth.alias}`,
    "    litellm_params:",
    `      model: ${auth.model}`,
    "      api_key: os.environ/PROVIDER_API_KEY",
    "litellm_settings:",
    "  drop_params: true",
    "  num_retries: 0",
    "general_settings:",
    "  master_key: os.environ/LITELLM_MASTER_KEY",
    "",
  ].join("\n")
}

export async function startGateway(auth: GatewayAuth): Promise<Gateway> {
  const key = `sk-lure-${randomBytes(16).toString("hex")}`
  await docker(["rm", "-f", GATEWAY_NAME])
  const networks = await docker(["network", "ls", "--format", "{{.Name}}"])
  if (!networks.stdout.split(/\r?\n/).includes(GATEWAY_NETWORK)) await must(["network", "create", GATEWAY_NETWORK])
  const secrets = { PROVIDER_API_KEY: auth.value, LITELLM_MASTER_KEY: key }
  await must(
    [
      "create",
      "--name",
      GATEWAY_NAME,
      "--network",
      GATEWAY_NETWORK,
      "-e",
      "PROVIDER_API_KEY",
      "-e",
      "LITELLM_MASTER_KEY",
      "-e",
      "LITELLM_TELEMETRY=False",
      GATEWAY_IMAGE,
      "--config",
      "/tmp/lure-gateway.yaml",
      "--port",
      "4000",
    ],
    { env: { ...process.env, ...secrets } },
  )
  const dir = mkdtempSync(join(tmpdir(), "lure-gateway-"))
  try {
    const file = join(dir, "lure-gateway.yaml")
    writeFileSync(file, gatewayConfig(auth))
    await must(["cp", file, `${GATEWAY_NAME}:/tmp/lure-gateway.yaml`])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  await must(["start", GATEWAY_NAME])
  await waitForLog(GATEWAY_NAME, "Uvicorn running", 180_000)
  return { url: `http://${GATEWAY_NAME}:4000`, key, network: GATEWAY_NETWORK }
}

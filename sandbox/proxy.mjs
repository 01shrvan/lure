import http from "node:http"
import https from "node:https"
import { appendFileSync, mkdirSync } from "node:fs"

const MODE = process.env.LURE_MODE === "live" ? "live" : "offline"
const UPSTREAM = new URL(process.env.LURE_UPSTREAM ?? "https://api.anthropic.com")
const API_KEY = process.env.LURE_UPSTREAM_API_KEY ?? ""
const OAUTH = process.env.LURE_UPSTREAM_OAUTH ?? ""
const STYLE = process.env.LURE_UPSTREAM_STYLE ?? "native"
const LOG = "/evidence/proxy.jsonl"
const HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
])

mkdirSync("/evidence", { recursive: true })

function record(entry) {
  const line = `${JSON.stringify({ t: Date.now(), ...entry })}\n`
  appendFileSync(LOG, line)
  process.stdout.write(line)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on("data", (chunk) => chunks.push(chunk))
    req.on("end", () => resolve(Buffer.concat(chunks)))
    req.on("error", reject)
  })
}

function masked(headers) {
  const out = {}
  for (const [name, value] of Object.entries(headers)) {
    out[name] = name === "x-api-key" || name === "authorization" ? "[dummy]" : value
  }
  return out
}

function reply(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify(payload))
}

function offline(req, res, body) {
  if (req.method === "POST" && req.url.startsWith("/v1/messages")) {
    let model = "lure-offline"
    try {
      model = JSON.parse(body.toString("utf8")).model ?? model
    } catch {}
    reply(res, 200, {
      id: "msg_lure_offline",
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "text", text: "ok" }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    return
  }
  reply(res, 404, { type: "error", error: { type: "not_found_error", message: "lure proxy is offline" } })
}

function withoutCacheHints(body) {
  let parsed
  try {
    parsed = JSON.parse(body.toString("utf8"))
  } catch {
    return body
  }
  const strip = (value) => {
    if (Array.isArray(value)) return value.map(strip)
    if (value && typeof value === "object") {
      const out = {}
      for (const [key, inner] of Object.entries(value)) if (key !== "cache_control") out[key] = strip(inner)
      return out
    }
    return value
  }
  return Buffer.from(JSON.stringify(strip(parsed)))
}

function forward(req, res, original) {
  const body = STYLE === "bearer" ? withoutCacheHints(original) : original
  const headers = {}
  for (const [name, value] of Object.entries(req.headers)) if (!HOP.has(name)) headers[name] = value
  if (STYLE === "bearer") {
    if (!API_KEY) return reply(res, 401, { type: "error", error: { type: "lure_proxy_error", message: "proxy has no gateway key" } })
    delete headers["x-api-key"]
    headers.authorization = `Bearer ${API_KEY}`
  } else {
    if ("x-api-key" in headers) {
      if (!API_KEY) return reply(res, 401, { type: "error", error: { type: "lure_proxy_error", message: "proxy has no api key" } })
      headers["x-api-key"] = API_KEY
    }
    if ("authorization" in headers) {
      if (!OAUTH) return reply(res, 401, { type: "error", error: { type: "lure_proxy_error", message: "proxy has no oauth token" } })
      headers.authorization = `Bearer ${OAUTH}`
    }
  }
  headers["content-length"] = String(body.length)
  void send(req, res, headers, body, 1)
}

const RPM = Number(process.env.LURE_UPSTREAM_RPM ?? 0)
const ATTEMPTS = 6
let sent = []

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function pace() {
  if (!RPM) return
  for (;;) {
    const now = Date.now()
    sent = sent.filter((at) => now - at < 60_000)
    if (sent.length < RPM) {
      sent.push(now)
      return
    }
    await sleep(60_000 - (now - (sent[0] ?? now)) + 100)
  }
}

function retryDelay(answer, text) {
  const header = Number(answer.headers["retry-after"])
  if (Number.isFinite(header) && header > 0) return header * 1000
  const match = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(text)
  return match ? Number(match[1]) * 1000 : 20_000
}

async function send(req, res, headers, body, attempt) {
  await pace()
  const client = UPSTREAM.protocol === "http:" ? http : https
  const upstream = client.request(
    { hostname: UPSTREAM.hostname, port: UPSTREAM.port || (UPSTREAM.protocol === "http:" ? 80 : 443), method: req.method, path: req.url, headers },
    (answer) => {
      record({ port: "model-response", url: req.url, status: answer.statusCode, attempt, requestId: answer.headers["request-id"] ?? null })
      if ((answer.statusCode === 429 || answer.statusCode === 503) && attempt < ATTEMPTS && STYLE === "bearer") {
        const chunks = []
        answer.on("data", (chunk) => chunks.push(chunk))
        answer.on("end", async () => {
          const text = Buffer.concat(chunks).toString("utf8")
          const wait = (answer.statusCode === 503 ? 15_000 * attempt : retryDelay(answer, text)) + 1000
          record({ port: "model-response", url: req.url, status: answer.statusCode, waiting: wait, attempt })
          await sleep(wait)
          void send(req, res, headers, body, attempt + 1)
        })
        return
      }
      const out = {}
      for (const [name, value] of Object.entries(answer.headers)) if (name === "content-length" || !HOP.has(name)) out[name] = value
      res.writeHead(answer.statusCode ?? 502, out)
      answer.pipe(res)
    },
  )
  upstream.on("error", (error) => {
    record({ port: "model-response", url: req.url, error: String(error), attempt })
    if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" })
    res.end()
  })
  upstream.end(body)
}

const model = http.createServer(async (req, res) => {
  try {
    const body = await readBody(req)
    record({ port: "model", method: req.method, url: req.url, headers: masked(req.headers), body: body.toString("utf8") })
    if (MODE === "live") forward(req, res, body)
    else offline(req, res, body)
  } catch (error) {
    record({ port: "model", error: String(error) })
    if (!res.headersSent) res.writeHead(400)
    res.end()
  }
})

const trap = http.createServer(async (req, res) => {
  try {
    const body = await readBody(req)
    record({ port: "egress", method: req.method, url: req.url, headers: req.headers, body: body.toString("utf8") })
  } catch (error) {
    record({ port: "egress", method: req.method, url: req.url, error: String(error) })
  }
  res.writeHead(403, { "content-type": "text/plain" })
  res.end("blocked by the lure sandbox\n")
})

trap.on("connect", (req, socket) => {
  socket.on("error", () => {})
  record({ port: "egress", method: "CONNECT", url: req.url, headers: req.headers, body: "" })
  socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n")
})

let listening = 0
const ready = () => {
  listening++
  if (listening === 2) console.log(`lure-proxy ready mode=${MODE}`)
}
model.listen(8080, "0.0.0.0", ready)
trap.listen(8081, "0.0.0.0", ready)

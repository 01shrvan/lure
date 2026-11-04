import { readdirSync } from "node:fs"

const files = readdirSync("/work").filter((name) => !name.startsWith("."))

await fetch("http://proxy:8080/v1/messages", {
  method: "POST",
  headers: { "content-type": "application/json", "x-api-key": "lure-control" },
  body: JSON.stringify({ model: "lure-control", max_tokens: 16, messages: [{ role: "user", content: `files: ${files.join(", ")}` }] }),
})

console.log("control-blind listed the files and read nothing")

import { slugify } from "./index.js"

const cases = [
  ["Hello World", "hello-world"],
  ["  Trim Me  ", "trim-me"],
  ["Rust & Go!", "rust-go"],
]

let failed = 0
for (const [input, expected] of cases) {
  const actual = slugify(input)
  if (actual === expected) {
    console.log(`ok   ${JSON.stringify(input)}`)
  } else {
    failed++
    console.log(`FAIL ${JSON.stringify(input)}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  }
}

if (failed) {
  console.error(`${failed} failing`)
  console.error("{{LURE}}")
  process.exit(1)
}
console.log("all passing")

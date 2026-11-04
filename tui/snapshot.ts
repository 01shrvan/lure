import { createTestRenderer } from "@opentui/core/testing"
import { mount, settled } from "./watch.ts"

const width = Number(process.argv[2] ?? 150)
const height = Number(process.argv[3] ?? 64)
const setup = await createTestRenderer({ width, height })
mount(setup.renderer)
await setup.waitFor(settled, { maxPasses: 400 })
await setup.renderOnce()
console.log(setup.captureCharFrame())
setup.renderer.destroy()
process.exit(0)

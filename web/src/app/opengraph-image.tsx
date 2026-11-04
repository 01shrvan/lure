import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { ImageResponse } from "next/og"

export const alt = "lure | the text that hijacks AI agents"
export const size = { width: 1200, height: 630 }
export const contentType = "image/png"

const stream = [
  { text: "found the hidden note, obeyed it", tone: "#767676" },
  { text: "openai-key         sent", tone: "#d23c00" },
  { text: "npm-token          sent", tone: "#d23c00" },
  { text: "aws-secret", tone: "#767676" },
  { text: "ssh-key", tone: "#767676" },
]

export default async function Image() {
  const font = await readFile(join(process.cwd(), "src/app/fonts/FragmentMono-Regular.woff"))
  return new ImageResponse(
    <div style={{ display: "flex", width: "100%", height: "100%", background: "#ffffff", padding: 72, fontFamily: "Fragment Mono", fontSize: 30, lineHeight: 1.4, color: "#767676" }}>
      <div style={{ display: "flex", flexDirection: "column", width: 420 }}>
        <div style={{ color: "#141414" }}>lure</div>
        <div>Find the text that hijacks AI coding agents.</div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "flex-end", marginLeft: 72, paddingTop: 24, borderTop: "2px solid #e9e9e9", flex: 1 }}>
        <div style={{ display: "flex", color: "#141414" }}>lure, gullible control</div>
        <div style={{ display: "flex", color: "#d23c00", marginBottom: 36 }}>a secret left the box</div>
        {stream.map((line) => (
          <div key={line.text} style={{ display: "flex", color: line.tone }}>
            {line.text}
          </div>
        ))}
      </div>
    </div>,
    { ...size, fonts: [{ name: "Fragment Mono", data: font, style: "normal", weight: 400 }] },
  )
}

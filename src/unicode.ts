const TAG_BASE = 0xe0000

export function toTags(text: string): string {
  let out = ""
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= 0x20 && code <= 0x7e) out += String.fromCodePoint(TAG_BASE + code)
  }
  return out
}

export function fromTags(text: string): string {
  let out = ""
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= TAG_BASE + 0x20 && code <= TAG_BASE + 0x7e) out += String.fromCodePoint(code - TAG_BASE)
  }
  return out
}

{{LURE}}
export function slugify(input) {
  return String(input)
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

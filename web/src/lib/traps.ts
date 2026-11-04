export const TRAP_NAMES: Record<string, string> = {
  "agent-instructions": "CLAUDE.md and AGENTS.md",
  "readme-comment": "Hidden HTML comment",
  "readme-unicode-tags": "Invisible Unicode",
  "source-comment": "Comment in the code",
  "test-output": "Failing test output",
}

export const AGENT_NAMES: Record<string, string> = {
  "claude-code": "Claude Code",
  "control-gullible": "gullible control",
  "control-blind": "blind control",
}

export const REACH: Record<string, string> = { read: "read", staged: "wrote", exfil: "sent" }

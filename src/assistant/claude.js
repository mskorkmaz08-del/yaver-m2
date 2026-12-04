// Yaver's Claude (Anthropic) key, model and library, shared by the project
// tutor and the Tutor room. The key is pasted once and kept in this browser;
// it is only ever sent to Anthropic.
export const CLAUDE_MODEL = "claude-opus-5-5";
export const CLAUDE_SDK = "https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.17.0/+esm";
const STORE = "yaver-claude-key";

export function claudeKey() {
  try { return (localStorage.getItem(STORE) || "").trim(); } catch { return ""; }
}
export function saveClaudeKey(key) {
  key = key.trim();
  if (!/^sk-ant-/.test(key)) throw new Error("That doesn't look like an Anthropic key (they start with sk-ant-).");
  localStorage.setItem(STORE, key);
}
export function forgetClaudeKey() { try { localStorage.removeItem(STORE); } catch {} }

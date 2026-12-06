// Yaver's Claude (Anthropic) key, model and library, shared by the project
// tutor and the Tutor room. The key is pasted once and kept in this browser;
// it is only ever sent to Anthropic.
// The Claude model Mustafa picks (Tutor room): the same choice for Claude on his
// Mac (Claude Code's aliases) and for an API key (the model ids).
export const CLAUDE_MODELS = [
  { id: "opus", label: "Opus", api: "claude-opus-5-5", note: "Smartest; uses your plan's limits fastest" },
  { id: "sonnet", label: "Sonnet", api: "claude-sonnet-5-5", note: "Quick and smart (default)" },
  { id: "haiku", label: "Haiku", api: "claude-haiku-5-5", note: "Fastest and lightest" },
];
const MODEL_STORE = "yaver-claude-model";
export function claudeModel() {
  let id = "";
  try { id = localStorage.getItem(MODEL_STORE) || ""; } catch {}
  return CLAUDE_MODELS.find((m) => m.id === id) || CLAUDE_MODELS[1];
}
export function setClaudeModel(id) {
  if (!CLAUDE_MODELS.some((m) => m.id === id)) return;
  try { localStorage.setItem(MODEL_STORE, id); } catch {}
  dispatchEvent(new CustomEvent("yaver-claude-model", { detail: id }));
}
// Request fields for the chosen model over the API. Haiku has no server-side fallback.
export function claudeRequest() {
  const m = claudeModel();
  return m.id === "haiku" ? { model: m.api } : { model: m.api, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
}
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

const SAFE_ENVIRONMENT_KEYS = new Set([
  "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "HOME", "USERPROFILE",
  "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "LANG", "LC_ALL", "TERM", "COLORTERM",
]);

/** Build an environment for host CLIs without passing the controller's secrets. */
export function buildChildEnvironment(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of SAFE_ENVIRONMENT_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  if (!env.HOME && env.USERPROFILE) env.HOME = env.USERPROFILE;
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined && (SAFE_ENVIRONMENT_KEYS.has(key) || /^(CLAUDE_CONFIG_DIR|CODEX_HOME|GIT_TERMINAL_PROMPT|GIT_CONFIG_NOSYSTEM|GIT_INDEX_FILE|NO_COLOR)$/i.test(key))) {
      env[key] = value;
    }
  }
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

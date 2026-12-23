const os = require("node:os");
const originalUserInfo = os.userInfo.bind(os);
const marker = "AIC_TSX_USERINFO_FALLBACK";

// `tsx watch` starts a second Node process. Propagate this preload only through
// that local development process tree so its child hits the same fallback.
if (process.platform === "win32" && process.env[marker] !== "1") {
  process.env[marker] = "1";
  const preload = `--require=${__filename}`;
  process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, preload].filter(Boolean).join(" ");
}

// Codex's Windows sandbox identity has no registered profile directory, so
// libuv can return ENOMEM from os.userInfo even while other OS calls work.
// tsx uses only the username to name its temp cache. Keep the real OS call
// everywhere else, and use the inherited Windows account label only for that
// cache-name fallback.
os.userInfo = (...args) => {
  try {
    return originalUserInfo(...args);
  } catch (error) {
    if (
      process.platform !== "win32" ||
      error?.code !== "ERR_SYSTEM_ERROR" ||
      !String(error?.message).includes("uv_os_get_passwd")
    ) {
      throw error;
    }
    return {
      uid: 0,
      gid: 0,
      username: process.env.USERNAME || "windows-user",
      homedir: os.homedir(),
      shell: null,
    };
  }
};

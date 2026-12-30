// The test binary owns a private SQLite directory and accepts operations only,
// never file paths. A single FIFO preserves the order of concurrent reads.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";

export function openStore() {
  const env = { ...process.env };
  delete env.DEEPSEEK_API_KEY;
  const child = spawn(
    "cargo",
    [
      "test",
      "--locked",
      "--offline",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "--quiet",
      "--lib",
      "reminder::evaluation::stdio",
      "--",
      "--ignored",
      "--exact",
      "--nocapture",
    ],
    { env, stdio: ["pipe", "pipe", "inherit"] },
  );
  const done = once(child, "close");
  const pending = [];
  const fail = (error) =>
    pending.splice(0).forEach(({ reject }) => reject(error));
  child.stdin.on("error", fail);
  child.on("error", fail);
  child.on("close", () => fail(Error("Evaluation store stopped")));
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (!line.startsWith("REMI_EVAL ")) return;
    const { value, error } = JSON.parse(line.slice(10));
    const { resolve, reject } = pending.shift();
    if (error) reject(Error(error));
    else resolve(value);
  });
  return {
    call(cmd, args = {}) {
      if (child.stdin.destroyed)
        return Promise.reject(Error("Closed evaluation store"));
      return new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
        child.stdin.write(
          JSON.stringify({ cmd, args, now: Date.now() }) + "\n",
        );
      });
    },
    async close() {
      child.stdin.end();
      const [status] = await done;
      if (status !== 0) throw Error("Evaluation store failed");
    },
  };
}

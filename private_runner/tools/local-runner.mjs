import { promises as fs } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { requestControl, resolveControlSocket } from "../../skills/bitty-session-orchestrator/scripts/runner-control.mjs";

export async function requestLocalRunner(root, pathname, method, body) {
  const env = await fs.readFile(path.join(root, "private_runner/.env"), "utf8").then(parseEnv, error => {
    if (error.code !== "ENOENT") throw error;
    return {};
  });
  const socket = await resolveControlSocket(root, process.env.RUNNER_CONTROL_SOCKET || env.RUNNER_CONTROL_SOCKET);
  const tokenPath = path.resolve(root, process.env.BITTY_RUNNER_TOKEN_FILE || process.env.RUNNER_TOKEN_FILE
    || env.RUNNER_TOKEN_FILE || "private_runner/logs/runner-token");
  const stat = await fs.lstat(tokenPath);
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw new Error();
  const token = (await fs.readFile(tokenPath, "utf8")).trim();
  if (!/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw new Error();
  return requestControl(socket, pathname, {
    method, body, timeout: 10_000,
    headers: { authorization: `Bearer ${token}`, ...(body && { "content-type": "application/json" }) },
  });
}

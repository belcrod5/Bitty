const fs = require("node:fs");
const readline = require("node:readline");
const eventsPath = process.argv[2];
let marker = "";
function log(event) {
  fs.appendFileSync(eventsPath, `${JSON.stringify({ event, pid: process.pid, marker })}\n`);
}
log("start");
process.on("SIGUSR1", () => { marker = "retained state"; log("write"); });
process.on("SIGUSR2", () => log("read"));
process.on("exit", () => log("exit"));
process.on("SIGTERM", () => process.exit(0));
process.stdin.on("end", () => process.exit(0));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const result = message.method === "initialize"
    ? { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "lifetime-test", version: "1" } }
    : message.method === "tools/list" ? { tools: [] } : {};
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n`);
});

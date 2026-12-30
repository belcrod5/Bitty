import path from "node:path";

const [operation, stage] = process.argv.slice(2);
const root = path.resolve(import.meta.dirname, "../..");
if (operation === "runner-failure") {
  const { recordRestartFailure } = await import("../src/runner-restart.mjs");
  recordRestartFailure(root, stage);
} else {
  try {
    const { requestLocalRunner } = await import("./local-runner.mjs");
    const response = await requestLocalRunner(root, "/push/operation-completed", "POST", JSON.stringify({ operation, stage }));
    if (!response.ok) throw new Error();
    if (!(await response.json()).sent) console.warn("[push] No completion notification delivered.");
  } catch {
    console.warn("[push] Completion notification unavailable. Check the local Runner.");
  }
}

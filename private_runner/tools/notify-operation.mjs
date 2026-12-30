import path from "node:path";
import { requestLocalRunner } from "./local-runner.mjs";

try {
  const response = await requestLocalRunner(path.resolve(import.meta.dirname, "../.."),
    "/push/operation-completed", "POST", JSON.stringify({ operation: process.argv[2] }));
  if (!response.ok) throw new Error();
  if (!(await response.json()).sent) console.warn("[push] No completion notification delivered.");
} catch {
  console.warn("[push] Completion notification unavailable. Check the local Runner.");
}

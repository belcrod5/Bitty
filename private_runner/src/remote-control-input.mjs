export function validBrowserControlInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const keys = Object.keys(input).sort().join(",");
  if (input.focusRevision !== undefined && (typeof input.focusRevision !== "string" || !/^[A-Za-z0-9:-]{1,120}$/.test(input.focusRevision))) return false;
  if (input.type === "text") return ["text,type", "focusRevision,text,type"].includes(keys) && typeof input.text === "string" && input.text.length > 0 && input.text.length <= 4096;
  if (input.type === "key") return ["key,type", "focusRevision,key,type"].includes(keys) && ["Backspace", "Delete", "Enter", "Tab", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(input.key);
  if (!["down", "move", "up", "scroll", "contextmenu"].includes(input.type) || !Number.isFinite(input.x) || !Number.isFinite(input.y)
    || input.x < 0 || input.x > 1 || input.y < 0 || input.y > 1) return false;
  return input.type === "scroll"
    ? keys === "deltaX,deltaY,type,x,y" && [input.deltaX, input.deltaY].every((n) => Number.isFinite(n) && Math.abs(n) <= 2000)
    : keys === "type,x,y";
}

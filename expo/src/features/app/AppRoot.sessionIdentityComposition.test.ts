import { formatLlmSessionDisplayTitle } from "./utils/llmSession";

const { readFileSync } = jest.requireActual<typeof import("node:fs")>("node:fs");

test("keeps the resolved Backend identity through popup and selected-session read state", () => {
  const source = readFileSync(`${__dirname}/AppRoot.tsx`, "utf8");
  const popupSource = readFileSync(`${__dirname}/hooks/useOpenSessionHistoryPopup.ts`, "utf8");
  const markReadComposition = source.slice(
    source.indexOf("const markSessionReadFromContext"),
    source.indexOf("const markSelectedSessionUnreadFromContext")
  );
  const markUnreadComposition = source.slice(
    source.indexOf("const markSelectedSessionUnreadFromContext"),
    source.indexOf("const { refreshGitChangedFiles")
  );

  expect(source).toContain("markRead: markSessionReadFromContext");
  expect(popupSource).toContain("markRead(sessionId, params.source, directory, backendId)");
  expect(markReadComposition).toContain("backendId,");
  expect(markUnreadComposition).toContain("backendId: llmBackend");
});

test("limits selected history retries to the current restore request", () => {
  const source = readFileSync(`${__dirname}/AppRoot.tsx`, "utf8");
  expect(source).toMatch(/fetchRunnerSessionMessagesCached\(nextSessionId, directory, \{[^}]*isCurrentHydration: isLatestRestoreRequest/);
});

test("bounds custom title overrides before every panel snapshot update", () => {
  const source = readFileSync(`${__dirname}/AppRoot.tsx`, "utf8");
  const overrideProjectionStart = source.indexOf("let overrideTitle = \"\";");
  const overrideProjection = source.slice(
    overrideProjectionStart,
    source.indexOf("const clearPanelSnapshot", overrideProjectionStart)
  );
  const hydrationStart = source.indexOf("const hydratePanelFromSessionHistory = useCallback");
  const hydration = source.slice(
    hydrationStart,
    source.indexOf("const runtimeAfterHydration", hydrationStart)
  );

  expect(overrideProjection).toContain(
    "formatLlmSessionDisplayTitle(runnerSessionValue(sessionTitleOverridesById, entry.snapshot.backendId, candidateSessionId))"
  );
  expect(overrideProjection).toContain("selectedSessionTitle: expectedTitle");
  expect(hydration).toContain("const overrideTitle = formatLlmSessionDisplayTitle(");
  expect(hydration).toContain("selectedSessionTitle,");

  const selectedSessionTitle = formatLlmSessionDisplayTitle(`custom ${"🙂".repeat(10_000)}`);
  expect(Array.from(selectedSessionTitle)).toHaveLength(200);
  expect(selectedSessionTitle.endsWith("🙂…")).toBe(true);
});

test("carries a provisional session color into Runner state when the session ID resolves", () => {
  const source = readFileSync(`${__dirname}/AppRoot.tsx`, "utf8");
  const carry = source.slice(
    source.indexOf("function carrySessionMarkerColorToSyncedSession"),
    source.indexOf("function normalizedLlmDirectoryForRequest")
  );

  expect(carry).toContain("runnerSessionValue(sessionMarkerColorsById, llmBackend, nextSessionId)");
  expect(carry).toContain("runnerSessionValue(sessionMarkerColorsById, llmBackend, previousSessionId)");
  expect(carry).toContain("setSessionMarkerColorForSession(nextSessionId, previousMarkerColor, llmBackend)");
});

import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { Alert } from "react-native";
import { GitDiffRunningJobsSection } from "./GitDiffRunningJobsSection";

const startedAtMs = new Date("2026-12-01T09:30:00+09:00").getTime();
const job = {
  jobId: "script-1", path: "scripts/build.sh", command: "bash", args: ["scripts/build.sh"],
  cwd: "scripts", pid: 123, status: "failed", timeoutMs: 60000,
  startedAtMs, finishedAtMs: startedAtMs + 2300, durationMs: 2300, exitCode: 7, signal: "",
  stdout: "Compiling app\nBuild step failed", stderr: "Missing module: example\nCheck dependencies",
};
const props = {
  active: true, runnerUrl: "http://runner", runnerToken: "token", refreshSignal: 0, showInfoToast: jest.fn(),
};
const response = (data: unknown) => ({ ok: true, json: async () => data, text: async () => JSON.stringify(data) } as Response);

beforeEach(() => jest.spyOn(global, "fetch").mockResolvedValue(response({ jobs: [job] })));
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

test("shows a start date in the list and readable execution details with both log streams", async () => {
  const view = await render(<GitDiffRunningJobsSection {...props} />);
  const dateLabel = new Date(startedAtMs).toLocaleString(undefined, {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
  expect(await view.findByText(`開始 ${dateLabel}`)).toBeTruthy();
  expect(view.getByText("所要時間 2秒 · 終了コード 7")).toBeTruthy();
  await fireEvent.press(view.getByLabelText(`scripts/build.sh (失敗) 開始 ${dateLabel} の実行詳細`));
  expect(view.getByText("正常に終了しませんでした。 終了コード: 7")).toBeTruthy();
  expect(view.getByText("開始日時")).toBeTruthy();
  expect(view.getByText("終了日時")).toBeTruthy();
  expect(view.getByText("bash")).toBeTruthy();
  expect(view.getByText("引数（1行に1つ）")).toBeTruthy();
  expect(view.getByText("標準エラー · stderr")).toBeTruthy();
  for (const line of job.stderr.split("\n")) expect(view.getByText(line).props.selectable).toBe(true);
  expect(view.getByText("標準出力 · stdout")).toBeTruthy();
  for (const line of job.stdout.split("\n")) expect(view.getByText(line).props.selectable).toBe(true);
  expect(view.getByText("script-1")).toBeTruthy();
  await fireEvent.press(view.getByLabelText("実行詳細を閉じる"));
  expect(view.queryByText(job.stderr.split("\n")[0])).toBeNull();
});

test("keeps an open run live, preserves null exit codes and displays output even with empty stderr", async () => {
  jest.useFakeTimers();
  const running = { ...job, status: "running", finishedAtMs: 0, durationMs: 1000, exitCode: null, stdout: "Starting", stderr: "" };
  jest.mocked(fetch).mockResolvedValue(response({ jobs: [running] }));
  const view = await render(<GitDiffRunningJobsSection {...props} />);
  await waitFor(() => expect(view.getByText("経過 1秒")).toBeTruthy());
  expect(view.queryByText(/終了コード 0/)).toBeNull();
  await fireEvent.press(view.getByRole("button", { name: /の実行詳細$/ }));
  expect(view.getByText("Starting")).toBeTruthy();
  expect(view.getByText("出力はありません")).toBeTruthy();
  jest.mocked(fetch).mockResolvedValue(response({ jobs: [{ ...job, stdout: "Output-only failure", stderr: "" }] }));
  await act(async () => { jest.advanceTimersByTime(1500); });
  await waitFor(() => expect(view.getByText("Output-only failure")).toBeTruthy());
  expect(view.getByText("正常に終了しませんでした。 終了コード: 7")).toBeTruthy();
  expect(view.queryByText("停止する")).toBeNull();
});

test.each([
  ["timed_out", "制限時間 1分 0秒 を超えたため停止しました。 (SIGTERM)"],
  ["killed", "停止要求によって終了しました。 (SIGTERM)"],
  ["failed", "正常に終了しませんでした。 終了コード: -1 (SIGTERM)"],
])("explains %s exits without assuming stderr contains a message", async (status, message) => {
  jest.mocked(fetch).mockResolvedValue(response({ jobs: [{ ...job, status, exitCode: -1, signal: "SIGTERM", stdout: "", stderr: "" }] }));
  const view = await render(<GitDiffRunningJobsSection {...props} />);
  await waitFor(() => expect(view.getByText("build.sh")).toBeTruthy());
  await fireEvent.press(view.getByRole("button", { name: /の実行詳細$/ }));
  expect(view.getByText(message)).toBeTruthy();
  expect(view.getAllByText("出力はありません")).toHaveLength(2);
});

test("retains confirmation before stopping and rerunning a script", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.mocked(fetch).mockResolvedValue(response({ jobs: [{ ...job, status: "running", finishedAtMs: 0, exitCode: null }] }));
  const view = await render(<GitDiffRunningJobsSection {...props} />);
  await waitFor(() => expect(view.getByText("build.sh")).toBeTruthy());
  await fireEvent.press(view.getByRole("button", { name: /の実行詳細$/ }));
  await fireEvent.press(view.getByText("停止する"));
  expect(alert).toHaveBeenLastCalledWith("停止確認", expect.any(String), expect.any(Array));
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () => { alert.mock.calls[0][2]?.find((button) => button.text === "停止する")?.onPress?.(); });
  expect(fetch).toHaveBeenCalledWith("http://runner/scripts/kill", expect.objectContaining({ method: "POST", body: JSON.stringify({ jobId: "script-1" }) }));
  await fireEvent.press(view.getByText("再実行する"));
  expect(alert).toHaveBeenLastCalledWith("再実行確認", expect.any(String), expect.any(Array));
  jest.mocked(fetch).mockResolvedValueOnce(response({ ok: true, job: { jobId: "new-run" } }));
  await act(async () => { alert.mock.calls[1][2]?.find((button) => button.text === "再実行する")?.onPress?.(); });
  expect(fetch).toHaveBeenCalledWith("http://runner/scripts/start", expect.objectContaining({ method: "POST", body: JSON.stringify({ path: "scripts/build.sh" }) }));
  expect(view.queryByLabelText("実行詳細を閉じる")).toBeNull();
});

test("clears details and ignores a connection's late response after deactivation", async () => {
  const view = await render(<GitDiffRunningJobsSection {...props} />);
  await waitFor(() => expect(view.getByText("build.sh")).toBeTruthy());
  await fireEvent.press(view.getByRole("button", { name: /の実行詳細$/ }));
  expect(view.getByText(job.stderr.split("\n")[0])).toBeTruthy();
  let resolveNew: (response: Response) => void = () => {};
  jest.mocked(fetch).mockImplementation(() => new Promise((resolve) => { resolveNew = resolve; }));
  await view.rerender(<GitDiffRunningJobsSection {...props} runnerUrl="http://new-runner" />);
  expect(view.queryByText(job.stderr.split("\n")[0])).toBeNull();
  expect(view.queryByText("build.sh")).toBeNull();
  await view.rerender(<GitDiffRunningJobsSection {...props} active={false} />);
  await act(async () => { resolveNew(response({ jobs: [job] })); });
  expect(view.queryByText("build.sh")).toBeNull();
});

test("shows refresh failures inside open details while preserving the last logs", async () => {
  jest.useFakeTimers();
  const view = await render(<GitDiffRunningJobsSection {...props} />);
  await waitFor(() => expect(view.getByText("build.sh")).toBeTruthy());
  await fireEvent.press(view.getByRole("button", { name: /の実行詳細$/ }));
  jest.mocked(fetch).mockRejectedValue(new Error("Network request failed"));
  await act(async () => { jest.advanceTimersByTime(1500); });
  expect(view.getByText("最新情報を取得できません: Network request failed")).toBeTruthy();
  expect(view.getByText(job.stderr.split("\n")[0])).toBeTruthy();
});

test.each(["stdout", "stderr"] as const)("virtualizes large multiline %s output", async (stream) => {
  const output = Array.from({ length: 12000 }, (_, index) => `CompileC file-${index}.o`).join("\n");
  jest.mocked(fetch).mockResolvedValue(response({ jobs: [{ ...job, stdout: "", stderr: "", [stream]: output }] }));
  const view = await render(<GitDiffRunningJobsSection {...props} />);
  await waitFor(() => expect(view.getByText("build.sh")).toBeTruthy());
  await fireEvent.press(view.getByRole("button", { name: /の実行詳細$/ }));

  expect(view.queryByText(output)).toBeNull();
  const visibleLines = view.getAllByText(/^CompileC file-\d+\.o$/);
  expect(visibleLines.length).toBeGreaterThan(1);
  expect(visibleLines.length).toBeLessThan(12000);
  expect(view.getByText("CompileC file-0.o").props.selectable).toBe(true);
});

test.each(["stdout", "stderr"] as const)("bounds native text rows for a long %s compiler command without losing its start", async (stream) => {
  const output = "X".repeat(900000);
  jest.mocked(fetch).mockResolvedValue(response({ jobs: [{ ...job, stdout: "", stderr: "", [stream]: output }] }));
  const view = await render(<GitDiffRunningJobsSection {...props} />);
  await waitFor(() => expect(view.getByText("build.sh")).toBeTruthy());
  await fireEvent.press(view.getByRole("button", { name: /の実行詳細$/ }));

  expect(view.queryByText(output)).toBeNull();
  const visibleChunks = view.getAllByText(/^X+$/);
  expect(visibleChunks.length).toBeGreaterThan(1);
  expect(visibleChunks.length).toBeLessThan(450);
  expect(visibleChunks.every((node) => String(node.props.children).length === 2000 && node.props.selectable)).toBe(true);
});

test("renders line endings and colored build logs as readable rows without whitespace gaps", async () => {
  const stdout = "\n \n\u001b[32m   Compile build\u001b[0m\rProgress 50%\r\n\n\nDone\n\t\n";
  jest.mocked(fetch).mockResolvedValue(response({ jobs: [{ ...job, stdout, stderr: " \r\n\t" }] }));
  const view = await render(<GitDiffRunningJobsSection {...props} />);
  await waitFor(() => expect(view.getByText("build.sh")).toBeTruthy());
  await fireEvent.press(view.getByRole("button", { name: /の実行詳細$/ }));

  expect(view.getByText("出力はありません")).toBeTruthy();
  expect(view.getByText("Compile build").props.children).toBe("   Compile build");
  expect(view.getByText("Progress 50%").props.selectable).toBe(true);
  expect(view.getByText("Done")).toBeTruthy();
  expect(view.getAllByText(" ", { normalizer: (text) => text })).toHaveLength(1);
  expect(view.queryByText(/\u001b/)).toBeNull();
});

test("preserves every character and Unicode boundaries when wrapping a long log line into rows", async () => {
  const first = `${"a".repeat(1999)}🙂`;
  const middle = "b".repeat(2000);
  const last = "last compiler argument";
  jest.mocked(fetch).mockResolvedValue(response({ jobs: [{ ...job, stdout: first + middle + last, stderr: "" }] }));
  const view = await render(<GitDiffRunningJobsSection {...props} />);
  await waitFor(() => expect(view.getByText("build.sh")).toBeTruthy());
  await fireEvent.press(view.getByRole("button", { name: /の実行詳細$/ }));
  const visibleRows = [first, middle, last].map((chunk) => view.getByText(chunk).props.children);
  expect(visibleRows.join("")).toBe(first + middle + last);
});

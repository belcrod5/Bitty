import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  SafeAreaView,
  SectionList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useAppStyles } from "../styles";
import { useVisualTheme } from "../theme/VisualThemeContext";
import { createStylesByTheme, type VisualTheme } from "../theme/visualThemes";
import { startRunnerShellScript } from "../utils/runnerFileContextMenu";
import { AppModal } from "./AppModal";

type ScriptJobStatus = "running" | "stopping" | "completed" | "failed" | "killed" | "timed_out";
type ScriptJob = {
  jobId: string;
  path: string;
  command: string;
  args: string[];
  cwd: string;
  pid: number;
  status: ScriptJobStatus;
  timeoutMs: number;
  startedAtMs: number;
  finishedAtMs: number;
  durationMs: number;
  exitCode: number | null;
  signal: string;
  stdout: string;
  stderr: string;
};
type JsonRecord = Record<string, unknown>;

type GitDiffRunningJobsSectionProps = {
  active: boolean;
  runnerUrl: string;
  runnerToken: string;
  refreshSignal: number;
  showInfoToast: (textRaw: unknown) => void;
  onLoadingChange?: (loading: boolean) => void;
};

const statusLabels: Record<ScriptJobStatus, string> = {
  running: "実行中", stopping: "停止要求中", completed: "完了",
  failed: "失敗", killed: "停止", timed_out: "タイムアウト",
};

function formatDateTime(ms: number) {
  if (!ms || !Number.isFinite(ms)) return "不明";
  return new Date(ms).toLocaleString(undefined, {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
}

function formatDuration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours) return `${hours}時間 ${minutes % 60}分 ${seconds % 60}秒`;
  if (minutes) return `${minutes}分 ${seconds % 60}秒`;
  return `${seconds}秒`;
}

function splitLogRows(output: string) {
  const rows: string[] = [];
  for (const line of output.replace(/\u001b\[[0-9;:]*m/g, "").split(/\r\n?|\n|\u2028|\u2029/)) {
    if (!line.trim()) {
      if (rows.length && rows.at(-1) !== "") rows.push("");
      continue;
    }
    // Bound native text layout even for compiler commands without line breaks.
    rows.push(...line.match(/.{1,2000}/gu) || []);
  }
  if (rows.at(-1) === "") rows.pop();
  return rows;
}

export function GitDiffRunningJobsSection({
  active, runnerUrl, runnerToken, refreshSignal, showInfoToast, onLoadingChange,
}: GitDiffRunningJobsSectionProps) {
  const appStyles = useAppStyles();
  const { theme, themeId } = useVisualTheme();
  const styles = stylesByTheme[themeId];
  const [jobs, setJobs] = useState<ScriptJob[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selectedJobId, setSelectedJobId] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const selectedJob = jobs.find((job) => job.jobId === selectedJobId);
  const logSections = useMemo(() => [
    { key: "stderr", title: "標準エラー · stderr", data: splitLogRows(selectedJob?.stderr || "") },
    { key: "stdout", title: "標準出力 · stdout", data: splitLogRows(selectedJob?.stdout || "") },
  ], [selectedJob?.stderr, selectedJob?.stdout]);
  const baseUrl = runnerUrl.trim().replace(/\/+$/, "");
  const token = runnerToken.trim();

  useEffect(() => { onLoadingChange?.(loading); }, [onLoadingChange, loading]);
  useEffect(() => { setJobs([]); setSelectedJobId(""); }, [baseUrl, token]);
  useEffect(() => { if (!active) setSelectedJobId(""); }, [active]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let inFlight = false;
    setLoading(true);
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        if (!baseUrl || !token) throw new Error("Runner URL または Runner Token が未設定です");
        const response = await fetch(`${baseUrl}/scripts/jobs`, {
          headers: { authorization: `Bearer ${token}` }, signal: controller.signal,
        });
        const data = await response.json() as JsonRecord;
        if (!response.ok) throw new Error(String(data.message || data.error || `HTTP ${response.status}`));
        const nextJobs = (Array.isArray(data.jobs) ? data.jobs : []).map((raw: unknown): ScriptJob => {
          const job = raw && typeof raw === "object" ? raw as JsonRecord : {};
          return {
            jobId: String(job.jobId || ""), path: String(job.path || ""),
            command: String(job.command || "bash"),
            args: Array.isArray(job.args) ? job.args.map(String) : [String(job.path || "")],
            cwd: String(job.cwd || "."), pid: Number(job.pid || 0),
            status: String(job.status || "") as ScriptJobStatus,
            timeoutMs: Number(job.timeoutMs || 0),
            startedAtMs: Number(job.startedAtMs || 0), finishedAtMs: Number(job.finishedAtMs || 0),
            durationMs: Number(job.durationMs || 0),
            exitCode: typeof job.exitCode === "number" && Number.isFinite(job.exitCode) ? job.exitCode : null,
            signal: String(job.signal || ""), stdout: String(job.stdout || ""), stderr: String(job.stderr || ""),
          };
        });
        if (!controller.signal.aborted) { setJobs(nextJobs); setError(""); }
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
      } finally {
        inFlight = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    const timer = setInterval(() => { void load(); }, 1500);
    return () => { controller.abort(); clearInterval(timer); };
  }, [active, baseUrl, token, refreshSignal, refreshVersion]);

  const confirmStop = (job: ScriptJob) => {
    Alert.alert("停止確認", `${job.path} を停止しますか？`, [
      { text: "キャンセル", style: "cancel" },
      { text: "停止する", style: "destructive", onPress: () => {
        void (async () => {
          try {
            const response = await fetch(`${baseUrl}/scripts/kill`, {
              method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
              body: JSON.stringify({ jobId: job.jobId }),
            });
            const data = await response.json() as JsonRecord;
            if (!response.ok) throw new Error(String(data.message || data.error || `HTTP ${response.status}`));
            showInfoToast(`停止要求を送信: ${job.path}`);
            setRefreshVersion((version) => version + 1);
          } catch (err) { Alert.alert("停止失敗", err instanceof Error ? err.message : String(err)); }
        })();
      } },
    ]);
  };

  const confirmRerun = (job: ScriptJob) => {
    Alert.alert("再実行確認", `${job.path} を再実行しますか？`, [
      { text: "キャンセル", style: "cancel" },
      { text: "再実行する", onPress: () => {
        void startRunnerShellScript({ runnerUrl, runnerToken, path: job.path, allowExternal: job.path.startsWith("/") })
          .then((result) => {
            if (!result.ok) throw new Error("スクリプトの起動に失敗しました。");
            showInfoToast(`再実行開始: ${job.path}`);
            setSelectedJobId("");
            setRefreshVersion((version) => version + 1);
          })
          .catch((err) => { Alert.alert("再実行失敗", err instanceof Error ? err.message : String(err)); });
      } },
    ]);
  };

  const statusTone = (status: ScriptJobStatus) => status === "completed" ? theme.tones.success
    : status === "running" ? theme.tones.progress
      : status === "stopping" || status === "killed" ? theme.tones.warning : theme.tones.danger;
  const renderStatus = (job: ScriptJob) => {
    const tone = statusTone(job.status);
    return <Text style={[styles.status, { color: tone.foreground, backgroundColor: tone.background, borderColor: tone.border }]}>
      {statusLabels[job.status] || job.status}
    </Text>;
  };

  return (
    <View style={appStyles.gitDiffSectionCard}>
      <Text style={appStyles.gitDiffSectionTitle}>{`実行履歴 (${jobs.length})`}</Text>
      <Text style={appStyles.gitDiffSectionHint}>新しい実行順 · タップで詳細とログを表示</Text>
      {loading ? <View style={appStyles.gitDiffPanelStatusRow}>
        <ActivityIndicator size="small" color={theme.colors.primaryAction} />
        <Text style={appStyles.gitDiffPanelStatusText}>読み込み中...</Text>
      </View> : null}
      {error ? <Text style={appStyles.gitDiffPanelErrorText}>{error}</Text> : null}
      <View style={styles.list}>
        {jobs.map((job) => <TouchableOpacity
          key={job.jobId} style={[styles.row, { borderLeftColor: statusTone(job.status).foreground }]}
          onPress={() => setSelectedJobId(job.jobId)} accessibilityRole="button"
          accessibilityLabel={`${job.path} (${statusLabels[job.status] || job.status}) 開始 ${formatDateTime(job.startedAtMs)} の実行詳細`}
        >
          <View style={styles.rowHead}>
            <Text style={styles.filename} numberOfLines={1}>{job.path.split("/").pop() || job.jobId}</Text>
            {renderStatus(job)}
            <Text style={styles.chevron}>›</Text>
          </View>
          <Text style={styles.meta}>{`開始 ${formatDateTime(job.startedAtMs)}`}</Text>
          <Text style={styles.meta}>{`${job.finishedAtMs ? "所要時間" : "経過"} ${formatDuration(job.durationMs)}${job.exitCode !== null ? ` · 終了コード ${job.exitCode}` : ""}`}</Text>
          <Text style={styles.path} numberOfLines={1}>{job.path}</Text>
        </TouchableOpacity>)}
      </View>
      {!loading && !jobs.length ? <Text style={appStyles.gitDiffEmptyText}>実行履歴はありません</Text> : null}
      <AppModal visible={active && Boolean(selectedJobId)} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setSelectedJobId("")}>
        <SafeAreaView style={styles.sheet} accessibilityViewIsModal onAccessibilityEscape={() => setSelectedJobId("")}>
          <View style={styles.header}>
            <Text style={styles.heading}>実行詳細</Text>
            <TouchableOpacity style={styles.closeButton} onPress={() => setSelectedJobId("")} accessibilityRole="button" accessibilityLabel="実行詳細を閉じる">
              <Text style={styles.actionText}>閉じる</Text>
            </TouchableOpacity>
          </View>
          {selectedJob ? <>
            <SectionList
              style={styles.detailsList}
              contentContainerStyle={styles.content}
              sections={logSections}
              keyExtractor={(_row, index) => String(index)}
              stickySectionHeadersEnabled
              renderSectionHeader={({ section }) => <View style={styles.logHeader}>
                <Text style={styles.logLabel}>{section.title}</Text>
                {!section.data.length ? <Text style={styles.logEmpty}>出力はありません</Text> : null}
              </View>}
              renderItem={({ item }) => <Text selectable style={styles.logText}>{item || " "}</Text>}
              ListHeaderComponent={<View style={styles.detailsHeader}>
                {error ? <Text accessibilityRole="alert" style={appStyles.gitDiffPanelErrorText}>{`最新情報を取得できません: ${error}`}</Text> : null}
                <View style={styles.summary}>
                  {renderStatus(selectedJob)}
                  <Text selectable style={styles.title}>{selectedJob.path.split("/").pop() || selectedJob.jobId}</Text>
                  <Text selectable style={styles.path}>{selectedJob.path}</Text>
                  <Text style={styles.result}>
                    {selectedJob.status === "timed_out" ? `制限時間 ${formatDuration(selectedJob.timeoutMs)} を超えたため停止しました。`
                      : selectedJob.status === "killed" ? "停止要求によって終了しました。"
                        : selectedJob.status === "stopping" ? "停止を待っています。"
                          : selectedJob.status === "running" ? "実行中です。ログは自動更新されます。"
                            : `${selectedJob.status === "completed" ? "正常に終了しました。" : "正常に終了しませんでした。"} 終了コード: ${selectedJob.exitCode ?? "不明"}`}
                    {selectedJob.signal ? ` (${selectedJob.signal})` : ""}
                  </Text>
                </View>
                <View style={styles.card}>
                  {[
                    ["開始日時", formatDateTime(selectedJob.startedAtMs)],
                    ["終了日時", selectedJob.finishedAtMs ? formatDateTime(selectedJob.finishedAtMs) : "—"],
                    [selectedJob.finishedAtMs ? "所要時間" : "経過時間", formatDuration(selectedJob.durationMs)],
                    ["作業ディレクトリ", selectedJob.cwd],
                    ["実行プログラム", selectedJob.command],
                    ["引数（1行に1つ）", selectedJob.args.join("\n") || "—"],
                    ["プロセス ID", String(selectedJob.pid || "—")],
                    ["実行 ID", selectedJob.jobId],
                  ].map(([label, value]) => <View key={label} style={styles.field}>
                    <Text style={styles.label}>{label}</Text><Text selectable style={styles.value}>{value}</Text>
                  </View>)}
                </View>
                <Text style={styles.heading}>実行ログ</Text>
                <Text style={styles.meta}>標準エラーにも進捗が出る場合があります。両方の出力を確認できます。</Text>
              </View>}
            />
            <View style={styles.actions}>
              <TouchableOpacity style={styles.actionButton} accessibilityRole="button" onPress={() => confirmRerun(selectedJob)}><Text style={styles.actionText}>再実行する</Text></TouchableOpacity>
              {selectedJob.status === "running" ? <TouchableOpacity style={styles.actionButton} accessibilityRole="button" onPress={() => confirmStop(selectedJob)}><Text style={styles.dangerText}>停止する</Text></TouchableOpacity> : null}
            </View>
          </> : <Text style={styles.unavailable}>この実行の情報は保持されていません。</Text>}
        </SafeAreaView>
      </AppModal>
    </View>
  );
}

const stylesByTheme = createStylesByTheme((theme: VisualTheme) => StyleSheet.create({
  list: { gap: 10 },
  row: { borderWidth: theme.borders.thin, borderColor: theme.colors.borderMuted, borderLeftWidth: 3, borderRadius: 10, backgroundColor: theme.colors.surfaceRaised, padding: 12, gap: 6 },
  rowHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  filename: { flex: 1, fontSize: theme.typography.compact.fontSize, fontWeight: "700", color: theme.colors.textStrong },
  status: { alignSelf: "flex-start", borderWidth: theme.borders.thin, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3, fontSize: theme.typography.caption.fontSize, fontWeight: "700", flexShrink: 0 },
  chevron: { color: theme.colors.textMuted, fontSize: theme.typography.subtitle.fontSize },
  meta: { fontSize: theme.typography.caption.fontSize, color: theme.colors.textSecondary },
  path: { fontSize: theme.typography.caption.fontSize, color: theme.colors.textMuted },
  sheet: { flex: 1, backgroundColor: theme.colors.canvas },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, borderBottomWidth: theme.borders.divider, borderBottomColor: theme.colors.borderMuted },
  heading: { fontSize: theme.typography.subtitle.fontSize, fontWeight: "700", color: theme.colors.textStrong },
  closeButton: { minHeight: 48, justifyContent: "center", paddingLeft: 16 },
  detailsList: { flex: 1 },
  content: { padding: 20 },
  detailsHeader: { gap: 16, paddingBottom: 16 },
  summary: { gap: 10 },
  title: { fontSize: theme.typography.title.fontSize, fontWeight: "700", color: theme.colors.textStrong },
  result: { fontSize: theme.typography.compact.fontSize, lineHeight: theme.typography.compactRelaxed.lineHeight, color: theme.colors.textPrimary },
  card: { borderWidth: theme.borders.thin, borderColor: theme.colors.borderMuted, borderRadius: 10, backgroundColor: theme.colors.surfaceRaised, padding: 14, gap: 14 },
  field: { gap: 4 },
  label: { fontSize: theme.typography.caption.fontSize, color: theme.colors.textMuted },
  value: { fontSize: theme.typography.small.fontSize, color: theme.colors.textPrimary },
  logHeader: { backgroundColor: theme.colors.canvas, paddingTop: 12 },
  logLabel: { fontSize: theme.typography.small.fontSize, fontWeight: "700", color: theme.colors.textPrimary, backgroundColor: theme.colors.surfaceMuted, padding: 12 },
  logText: { paddingHorizontal: 12, backgroundColor: theme.colors.userCodeBlockSurface, fontFamily: Platform.OS === "ios" || Platform.OS === "macos" ? "Menlo" : "monospace", fontSize: theme.typography.small.fontSize, lineHeight: theme.typography.small.lineHeight, color: theme.colors.userCodeText },
  logEmpty: { padding: 12, color: theme.colors.textMuted, fontSize: theme.typography.small.fontSize },
  actions: { flexDirection: "row", gap: 12, padding: 16, borderTopWidth: theme.borders.divider, borderTopColor: theme.colors.borderMuted, backgroundColor: theme.colors.surface },
  actionButton: { flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center", borderRadius: 8, borderWidth: theme.borders.thin, borderColor: theme.colors.border },
  actionText: { color: theme.colors.primaryAction, fontSize: theme.typography.control.fontSize, fontWeight: "600" },
  dangerText: { color: theme.tones.danger.foreground, fontSize: theme.typography.control.fontSize, fontWeight: "600" },
  unavailable: { padding: 20, color: theme.colors.textMuted },
}));

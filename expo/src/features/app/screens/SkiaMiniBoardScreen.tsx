import { SessionSyncIndicator } from "../components/SessionSyncIndicator";
import { getPendingVoiceControlSignal } from "../utils/pendingVoiceNavigation";
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import {
  Alert,
  Animated,
  AppState,
  Platform,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  type LayoutRectangle,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import {
  BlurMask,
  Canvas,
  ClipOp,
  createPicture,
  FontWeight,
  Group,
  PaintStyle,
  Path,
  Picture,
  RoundedRect,
  Skia,
  StrokeCap,
  StrokeJoin,
  type SkImage,
  type SkPaint,
} from "@shopify/react-native-skia";
import { collectGraphemes } from "unicode-segmenter/grapheme";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import {
  cancelAnimation,
  Easing,
  runOnJS,
  runOnUI,
  useAnimatedReaction,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withDecay,
  withRepeat,
  withTiming,
  withSequence,
  type SharedValue,
  type WithTimingConfig,
} from "react-native-reanimated";
import { useRunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketContext";
import { parseOptionalSessionId } from "../utils/llmSession";
import { useAppShell } from "../contexts/AppShellContext";
import { useChatScreen } from "../contexts/ChatScreenContext";
import { useConversation } from "../contexts/ConversationContext";
import type { SessionPopupOrigin, SkiaBoardPopupHandle } from "../components/popupChatTypes";
import type { LlmSessionSource } from "../hooks/useLlmSessionExplorer";
import {
  useSkiaMiniChatSessions,
  type SkiaMiniBoardItem,
  type SkiaMiniChatSession,
} from "../hooks/useSkiaMiniChatSessions";
import { useOrchestratorActivities, type OrchestratorActivity } from "../hooks/useOrchestratorActivities";
import { RunningSessionCount } from "../components/RunningSessionCount";
import type { VoiceOrchestrator } from "../components/VoiceOrchestratorIcon";
import { SkiaBoardAttentionArrows } from "../components/SkiaBoardAttentionArrows";
import { SkiaBoardActivityStatus, activityStatusText } from "../components/SkiaBoardActivityStatus";
import { DIRECTORY_MARKER_COLORS } from "../theme/directoryMarkerColors";
import {
  normalizeRunnerPath,
  openRunnerFile,
  openRunnerFileContextMenu,
  type RunnerFileViewerTarget,
  type RunnerMediaFile,
} from "../utils/runnerFileContextMenu";
import { useWorkspaceFileMutations } from "../hooks/useWorkspaceFileMutations";
import { RunnerMediaViewer } from "../components/RunnerMediaViewer";
import { RunnerFileViewer } from "../components/RunnerFileViewer";
import { CodexStatusSummaryMenu } from "../components/CodexStatusSummaryMenu";
import { WorkspaceFileRenameDialog } from "../components/WorkspaceFileRenameDialog";
import { WorkspaceTextFileEditor } from "../components/WorkspaceTextFileEditor";
import { AppModal } from "../components/AppModal";
import { SessionContextMenu, type SessionContextMenuTarget } from "../components/SessionContextMenu";
import {
  SkiaBoardSectionDraft,
  SkiaBoardSectionOverlay,
  SkiaBoardSectionRegion,
} from "../components/SkiaBoardSection";
import { SkiaBoardSessionLinks } from "../components/SkiaBoardSessionLinks";
import { SkiaBoardSectionEditor } from "../components/SkiaBoardSectionEditor";
import {
  SkiaBoardCardAppearanceEditor,
  type SkiaBoardAppearanceTarget,
} from "../components/SkiaBoardCardAppearanceEditor";
import { useSkiaBoardCardImage } from "../hooks/useSkiaBoardCardImage";
import {
  SKIA_BOARD_MAX_SCALE as MAX_SCALE,
  SKIA_BOARD_MIN_SCALE as MIN_SCALE,
  useSkiaBoardViewportPersistence,
} from "../hooks/useSkiaBoardViewportPersistence";
import type { WorkspaceFileTarget } from "../utils/workspaceFiles";
import { USE_NATIVE_ANIMATION_DRIVER } from "../utils/animationDriver";
import { useReduceMotionEnabled } from "../hooks/useReduceMotionEnabled";
import { useVisualTheme } from "../theme/VisualThemeContext";
import { VoiceConversationScreen, type VoiceConversationPlayback } from "./VoiceConversationScreen";
import { VoiceConsultationScreen } from "./VoiceConsultationScreen";
import { createStylesByTheme, type VisualTheme } from "../theme/visualThemes";
import {
  SKIA_BOARD_MAX_TEXT_SCALE,
  SKIA_BOARD_MIN_TEXT_SCALE,
  SKIA_BOARD_TEXT_SCALE_STEP,
  skiaBoardCardDirectory,
} from "../utils/skiaBoardState";
import {
  cardPositionFromGrid,
  gridFromCardPosition,
  gridFromSectionRect,
  pointIsInsideCard,
  sectionIndexAtPoint,
  sectionMoveTargets,
  sectionRectFromGrid,
  sectionDragActionAtPoint,
  sectionRectFromPoints,
  SKIA_BOARD_CARD_GAP as CARD_GAP,
  SKIA_BOARD_CARD_HEIGHT as CARD_HEIGHT,
  skiaBoardCardHeight,
  SKIA_BOARD_MIN_SECTION_SIZE,
  SKIA_BOARD_MIN_CARD_WIDTH,
  SKIA_BOARD_PADDING as BOARD_PADDING,
  transformSectionRect,
  type SkiaBoardSectionDragAction,
  type SkiaBoardSectionRect,
} from "../utils/skiaBoardSectionGeometry";

const WHEEL_ZOOM_ANIMATION = {
  duration: 100,
  easing: Easing.out(Easing.cubic),
};
const VIEWPORT_ANIMATION = {
  duration: 300,
  easing: Easing.inOut(Easing.cubic),
};
// 指を止めてから離した場合など、この時間より古いピンチ速度では慣性を開始しない。
const PINCH_MOMENTUM_MAX_AGE_MS = 120;
// ピンチ終了(2本→1本)後の残り指の許容移動量。2本の指は完全同時には離れず微小な
// moveがほぼ必ず入るため、この範囲内なら速度サンプルを保持する。超えたら意図的な
// ドラッグとみなして破棄する(PanのminDistance=10と整合)。
const PINCH_REMAINING_TOUCH_SLOP = 10;
// 慣性を開始する最低速度。指を止めて離した時のジッター(数十px/s)では滑らせず、
// フリック(数百px/s以上)だけを通すための下限。scaleも同様の趣旨の下限。
const CAMERA_INERTIA_MIN_SPEED = 50;
const CAMERA_INERTIA_MIN_SCALE_SPEED = 0.5;
// 離し際の指の転がりは「静止→ごく短い高速移動」で、瞬間速度はしきい値を超えうる。
// フリックとの構造的な違いは連続した移動量なので、連続サンプル列(間隔<=64ms)内の
// 累積移動量がこの値に満たない成分は慣性へ採用しない。
const PINCH_MOMENTUM_MIN_FOCAL_TRAVEL = 24;
const PINCH_MOMENTUM_MIN_SCALE_TRAVEL = 0.08;
// 指では物理的に出せない速度(px/s)のfocal移動は座標系のジャンプとみなし、
// 速度サンプルとして採用せず基準位置だけを更新する。
const PINCH_FOCAL_JUMP_SPEED = 5000;

// ピンチ中に計測した直近のカメラ速度(focal移動とスケール変化)。
// focalDistance/scaleDistanceは連続サンプル列内の累積移動量(ギャップでリセット)。
type PinchMomentum = {
  focalX: number;
  focalY: number;
  scale: number;
  velocityX: number;
  velocityY: number;
  scaleVelocity: number;
  focalDistance: number;
  scaleDistance: number;
  at: number;
};
const EMPTY_PINCH_MOMENTUM: PinchMomentum = {
  focalX: 0,
  focalY: 0,
  scale: 1,
  velocityX: 0,
  velocityY: 0,
  scaleVelocity: 0,
  focalDistance: 0,
  scaleDistance: 0,
  at: 0,
};

// SkiaのTextは1つのtypefaceだけを使うため、日本語や絵文字へフォールバックできない。
// ParagraphにシステムのFontMgrを使わせ、Appleプラットフォーム共通のfallbackを有効にする。
const BOARD_FONT_FAMILIES = Platform.select({
  android: ["sans-serif"],
  default: [".AppleSystemUIFont"],
});

type BoardTextStyle = {
  color: string;
  fontSize: number;
  bold?: boolean;
};

function createBoardParagraph(
  text: string,
  width: number,
  style: BoardTextStyle
) {
  const builder = Skia.ParagraphBuilder.Make({ maxLines: 1, ellipsis: "…" });
  builder.pushStyle({
    color: Skia.Color(style.color),
    fontFamilies: BOARD_FONT_FAMILIES,
    fontSize: style.fontSize,
    ...(style.bold ? { fontStyle: { weight: FontWeight.Bold } } : {}),
  });
  builder.addText(text);
  const paragraph = builder.build();
  paragraph.layout(width);
  return paragraph;
}

function paragraphTextWidth(text: string, fontSize: number) {
  const paragraph = createBoardParagraph(text, 100_000, { color: "#000000", fontSize });
  try {
    return paragraph.getLongestLine();
  } finally {
    paragraph.dispose();
  }
}
const DEFAULT_SECTION_COLOR = "#3b82f6";

type CardPosition = { x: number; y: number };
type SectionMove = {
  action: "move";
  targets: ReturnType<typeof sectionMoveTargets>;
  dx: number;
  dy: number;
};
type ActiveSectionGesture =
  | { action: "blocked" }
  | { action: "create"; start: CardPosition }
  | SectionMove
  | {
      action: Exclude<SkiaBoardSectionDragAction, "move">;
      index: number;
      start: SkiaBoardSectionRect;
      current: SkiaBoardSectionRect;
    };
const EMPTY_DRAFT_SECTION: SkiaBoardSectionRect = { id: "draft", x: 0, y: 0, width: 0, height: 0 };

function fittingPrefixEnd(
  characters: readonly string[],
  start: number,
  end: number,
  font: { getTextWidth: (text: string) => number },
  maxWidth: number,
  suffix = ""
) {
  let low = start;
  let high = end;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (font.getTextWidth(`${characters.slice(start, middle).join("")}${suffix}`) <= maxWidth) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low;
}

function fittingSuffixStart(
  characters: readonly string[],
  start: number,
  end: number,
  font: { getTextWidth: (text: string) => number },
  maxWidth: number,
  prefix = ""
) {
  let low = start;
  let high = end;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (font.getTextWidth(`${prefix}${characters.slice(middle, end).join("")}`) <= maxWidth) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low;
}

export function fitTailTextLines(
  text: string,
  font: { getTextWidth: (text: string) => number },
  maxWidth: number
) {
  const characters = collectGraphemes(text);
  if (characters.length === 0) return [];
  if (font.getTextWidth(text) <= maxWidth) return [text];

  let firstLineEnd = fittingPrefixEnd(characters, 0, characters.length, font, maxWidth);
  if (firstLineEnd === 0) firstLineEnd = 1;
  if (firstLineEnd === characters.length) return [text];
  const firstLine = characters.slice(0, firstLineEnd).join("");
  const secondLine = characters.slice(firstLineEnd).join("");
  if (font.getTextWidth(secondLine) <= maxWidth) {
    return [
      firstLine,
      secondLine,
    ];
  }

  let lastLineStart = fittingSuffixStart(
    characters,
    0,
    characters.length,
    font,
    maxWidth
  );
  if (lastLineStart === characters.length) lastLineStart -= 1;
  const firstLineStart = fittingSuffixStart(
    characters,
    0,
    lastLineStart,
    font,
    maxWidth,
    "…"
  );
  return [
    `…${characters.slice(firstLineStart, lastLineStart).join("")}`,
    characters.slice(lastLineStart).join(""),
  ];
}

type BoardFooterIconKind = SkiaMiniChatSession["activityTrail"][number]["kind"] | "subagent";

const BOARD_FOOTER_ICON_PATHS: Record<BoardFooterIconKind, string> = {
  reading: "M0.8 1.5C2.6 1.5 4.1 2 5.5 3.1C6.9 2 8.4 1.5 10.2 1.5V9.4C8.4 9.4 6.9 9.8 5.5 10.6C4.1 9.8 2.6 9.4 0.8 9.4ZM5.5 3.1V10.6",
  writing: "M1 10L1.8 7.2L7.8 1.2L10.3 3.7L4.3 9.7ZM7.1 1.9L9.6 4.4M1.8 7.2L4.3 9.7",
  thinking: "M3.4 7.2C1.2 5.4 2.3 1.5 5.5 1.5S9.8 5.4 7.6 7.2C7.1 7.6 7 8 7 8.5H4C4 8 3.9 7.6 3.4 7.2ZM4 10.5H7M5.5 0V0.4M1 2L1.8 2.7M10 2L9.2 2.7",
  web: "M5.5 0.8A4.7 4.7 0 1 0 5.5 10.2A4.7 4.7 0 1 0 5.5 0.8ZM0.8 5.5H10.2M5.5 0.8C3.5 2.8 3.5 8.2 5.5 10.2M5.5 0.8C7.5 2.8 7.5 8.2 5.5 10.2",
  subagent: "M5.5 1A2.1 2.1 0 1 0 5.5 5.2A2.1 2.1 0 1 0 5.5 1ZM1.2 10.5C1.5 7.7 3 6.4 5.5 6.4S9.5 7.7 9.8 10.5",
};

type ActivityBadge = {
  orchestrator: VoiceOrchestrator;
  status: string;
  label: string;
  count: number;
  key: string;
  image?: SkImage | null;
  imageVersion?: number;
};
const EMPTY_ACTIVITY_BADGES: ActivityBadge[] = [];

export function placeOrchestratorActivities(
  activities: OrchestratorActivity[],
  items: SkiaMiniBoardItem[],
  orchestrators: VoiceOrchestrator[],
) {
  const cards = new Map<string, ActivityBadge[]>();
  const global: ActivityBadge[] = [];
  const names = new Map(orchestrators.map((item) => [item.id, item]));
  for (const activity of activities) {
    const ref = activity.sessionRef;
    const matches = ref ? items.filter((item) => item.kind === "session"
      && item.sessionId === ref.nativeSessionId
      && item.backendId === ref.backendId) : [];
    const cardId = matches.length === 1 ? matches[0].cardId : "";
    const target = cardId ? (cards.get(cardId) || []) : global;
    if (cardId && !cards.has(cardId)) cards.set(cardId, target);
    const key = activity.orchestratorId || "unknown";
    const existing = target.find((badge) => badge.key === key);
    const label = ref && !cardId
      ? `${ref.backendId}:${ref.nativeSessionId.slice(0, 8)} · ${activity.label}`
      : activity.label;
    if (existing) {
      existing.count += 1;
      if (activity.status === "running" || existing.status !== "running") {
        existing.status = activity.status;
        existing.label = label;
      }
    } else {
      const orchestrator = activity.orchestratorId ? names.get(activity.orchestratorId) : undefined;
      target.push({
        key,
        orchestrator: orchestrator || { id: key, name: "?", icon: "" },
        status: activity.status,
        label,
        count: 1,
      });
    }
  }
  return { cards, global };
}

type BoardCardProps = {
  cardWidth: number;
  index: number;
  positions: SharedValue<CardPosition[]>;
  item: SkiaMiniBoardItem;
  theme: VisualTheme;
  selected: boolean;
  selectionOpacity: SharedValue<number>;
  attentionOpacity: SharedValue<number>;
  titleFontSize: number;
  bodyFontSize: number;
  runnerUrl: string;
  runnerToken: string;
  activityBadges: ActivityBadge[];
};

// item(内容が変わった時だけidentityが変わる)以外のpropsは安定しているため、
// memoで「内容が変わったカードだけ」再レンダリングされる。
const BoardCard = memo(function BoardCard({
  cardWidth,
  index,
  positions,
  item,
  theme,
  selected,
  selectionOpacity,
  attentionOpacity,
  titleFontSize,
  bodyFontSize,
  runnerUrl,
  runnerToken,
  activityBadges,
}: BoardCardProps) {
  const transform = useDerivedValue(() => {
    const position = positions.value[index] || { x: 0, y: 0 };
    return [{ translateX: position.x }, { translateY: position.y }];
  });
  const contentWidth = cardWidth - 32;
  const cardHeight = skiaBoardCardHeight(item.kind);
  const boardImage = useSkiaBoardCardImage(
    runnerUrl,
    runnerToken,
    item.kind === "session" ? undefined : item.imagePath,
  );
  const messageContent =
    item.kind === "session" ? item.lastMessageContent.replace(/\s+/g, " ").trim() || "メッセージを読み込み中…" : "";
  const messageLines = useMemo(() => {
    if (!messageContent) return [];
    const widths = new Map<string, number>();
    return fitTailTextLines(
      messageContent,
      {
        getTextWidth: (text) => {
          const cached = widths.get(text);
          if (cached !== undefined) return cached;
          const width = paragraphTextWidth(text, bodyFontSize);
          widths.set(text, width);
          return width;
        },
      },
      contentWidth,
    );
  }, [bodyFontSize, contentWidth, messageContent]);
  const messageLineHeight = bodyFontSize * 1.25;
  const messageFirstBaseline = messageLines.length === 1 ? 69 : 69 - messageLineHeight / 2;
  const subagentText =
    item.kind !== "session"
      ? ""
      : item.subagentLoading
        ? "..."
        : item.subagentTotalCount === undefined ? "—" : `${item.subagentRunningCount}/${item.subagentTotalCount}`;
  const pendingInput = item.kind === "session" ? item.pendingInput : undefined;
  const blocking = pendingInput === "blocking";
  const questionTone = pendingInput === "async" ? theme.tones.info : theme.tones.warning;
  const footer = pendingInput === "async" ? "回答可能" : pendingInput ? "回答待ち"
    : item.kind === "session" ? item.updatedAtLabel : "";
  const answerStatus = blocking ? "作業停止中" : pendingInput === "async" ? "作業継続中" : "";
  // Reserve space for the subagent count even at minimum card width.
  const footerSize = pendingInput ? Math.min(bodyFontSize, (cardWidth - 76) / (footer.length + answerStatus.length)) : bodyFontSize;
  const answerLabelWidth = pendingInput ? (footer.length + answerStatus.length) * footerSize + 8 : 0;
  const subagentTextWidth = useMemo(
    () => subagentText ? Math.min(paragraphTextWidth(subagentText, bodyFontSize), cardWidth - 54 - answerLabelWidth) : 0,
    [bodyFontSize, subagentText, cardWidth, answerLabelWidth],
  );
  const subagentIconX = cardWidth - 30 - subagentTextWidth;
  const footerRightStart =
    item.kind === "session"
      ? subagentIconX - (item.activityTrail.length > 0 ? item.activityTrail.length * 15 + 8 : 8)
      : cardWidth - 16;
  const header = item.kind === "session" ? item.directoryName : "";
  const title = item.kind === "session" ? item.title : item.name;
  const detail = item.kind === "session" ? "" : skiaBoardCardDirectory(item);
  const isSession = item.kind === "session";
  const isResponding = isSession && item.isResponding;
  const hasScheduledExecution = isSession && item.hasScheduledExecution;
  const cardMutedTextColor = isResponding ? theme.colors.textSecondary : theme.board.textMuted;
  const markerFill = isSession
    ? DIRECTORY_MARKER_COLORS[item.markerColor] ?? theme.colors.border
    : theme.colors.accent;
  const showUnread = isSession && item.unread;
  const activityTrail = isSession ? item.activityTrail : [];
  // 配列の参照はitemsの再構築ごとに変わるため、内容ベースのキーでPicture再生成を判定する。
  const activityTrailKey = activityTrail.map((activity) => `${activity.kind}:${activity.active ? 1 : 0}`).join("|");
  const activityBadgeKey = activityBadges.map((badge) =>
    `${badge.key}:${badge.status}:${badge.label}:${badge.count}:${badge.orchestrator.name}:${badge.imageVersion || 0}`
  ).join("|");

  // カード内容(位置transform以外)は変わった時だけSkPictureへ焼き直す。パン・ズーム中の
  // 毎フレーム再生がカード1枚あたり save/concat/drawPicture の約3コマンドに減り、
  // ベクタ再生なのでズームしても劣化しない。選択枠は外で描画し、選択や点滅で本文を再生成しない。
  const picture = useMemo(
    () =>
      createPicture(
        (canvas) => {
          const fillPaint = (color: string, alpha?: number) => {
            const paint = Skia.Paint();
            paint.setAntiAlias(true);
            paint.setColor(Skia.Color(color));
            if (alpha !== undefined) paint.setAlphaf(alpha);
            return paint;
          };
          const strokePaint = (color: string, width: number) => {
            const paint = fillPaint(color);
            paint.setStyle(PaintStyle.Stroke);
            paint.setStrokeWidth(width);
            return paint;
          };
          const drawCardRect = (x: number, y: number, paint: SkPaint) => {
            canvas.drawRRect(Skia.RRectXY(Skia.XYWHRect(x, y, cardWidth, cardHeight), 14, 14), paint);
          };
          const drawText = (text: string, x: number, y: number, width: number, style: BoardTextStyle) => {
            const paragraph = createBoardParagraph(text, width, style);
            paragraph.paint(canvas, x, y);
            paragraph.dispose();
          };
          const drawFooterIcon = (kind: BoardFooterIconKind, x: number, color: string) => {
            const path = Skia.Path.MakeFromSVGString(BOARD_FOOTER_ICON_PATHS[kind]);
            if (!path) return;
            const paint = strokePaint(color, 1.2);
            paint.setStrokeCap(StrokeCap.Round);
            paint.setStrokeJoin(StrokeJoin.Round);
            canvas.save();
            canvas.translate(x, 90.5);
            canvas.drawPath(path, paint);
            canvas.restore();
            path.dispose();
          };

          drawCardRect(2, 4, fillPaint(theme.colors.shadow, 0.16));
          drawCardRect(0, 0, fillPaint(blocking ? questionTone.background : theme.board.cardSurface));
          if (isResponding && !pendingInput) {
            drawCardRect(0, 0, fillPaint(theme.tones.progress.border, 0.24));
          }
          drawCardRect(0, 0, blocking
            ? strokePaint(theme.colors.warningBorderStrong, theme.borders.focus)
            : strokePaint(theme.board.cardBorder, theme.borders.thin));
          if (!isSession) {
            if (boardImage) {
              const imageWidth = boardImage.width();
              const imageHeight = boardImage.height();
              const imageScale = Math.min(52 / imageWidth, 52 / imageHeight);
              const width = imageWidth * imageScale;
              const height = imageHeight * imageScale;
              canvas.drawImageRect(
                boardImage,
                Skia.XYWHRect(0, 0, imageWidth, imageHeight),
                Skia.XYWHRect(12 + (52 - width) / 2, (cardHeight - height) / 2, width, height),
                fillPaint("#ffffff"),
              );
            } else {
              const drawIconPath = (pathData: string, color: string, strokeWidth?: number) => {
                const path = Skia.Path.MakeFromSVGString(pathData);
                if (!path) return;
                canvas.drawPath(path, strokeWidth ? strokePaint(color, strokeWidth) : fillPaint(color));
                path.dispose();
              };
              if (item.kind === "directory") {
                drawIconPath("M14 27V22C14 19.8 15.8 18 18 18H31L35 23H59C61.8 23 64 25.2 64 28V54H14Z", "#b9e6ff");
                drawIconPath("M13 30C13 27.8 14.8 26 17 26H61C63.2 26 65 27.8 65 30L62 55C61.8 57 60 58 58 58H18C15.6 58 14 56.4 14 54Z", "#65b9f2");
                drawIconPath("M14 50H62.6L62 55C61.8 57 60 58 58 58H18C15.6 58 14 56.4 14 54Z", "#439bdc");
                drawIconPath("M17 29H61", "#e6f7ff", 1.4);
              } else {
                drawIconPath("M24 13H45L56 24V55C56 57.2 54.2 59 52 59H24C21.8 59 20 57.2 20 55V17C20 14.8 21.8 13 24 13Z", "#f7fbff");
                drawIconPath("M20 49H56V55C56 57.2 54.2 59 52 59H24C21.8 59 20 57.2 20 55Z", "#e2f1fc");
                drawIconPath("M45 13V21C45 23.2 46.8 25 49 25H56Z", "#91c9f3");
                drawIconPath("M24 13H45L56 24V55C56 57.2 54.2 59 52 59H24C21.8 59 20 57.2 20 55V17C20 14.8 21.8 13 24 13Z", "#90b8d3", 1);
              }
            }
            const textX = 78;
            const textWidth = cardWidth - textX - 14;
            canvas.save();
            canvas.clipRect(Skia.XYWHRect(textX, 8, textWidth, cardHeight - 16), ClipOp.Intersect, true);
            drawText(title, textX, 20, textWidth, {
              fontSize: titleFontSize,
              bold: true,
              color: theme.board.textPrimary,
            });
            drawText(detail, textX, 43, textWidth, {
              fontSize: bodyFontSize,
              color: theme.board.textMuted,
            });
            canvas.restore();
            return;
          }
          if (pendingInput) {
            const x = cardWidth - (activityBadges.length ? 25 : 14);
            canvas.drawCircle(x, 3, 12, fillPaint(theme.board.cardSurface));
            canvas.drawCircle(x, 3, 10.5, fillPaint(blocking ? theme.colors.warningBorderStrong : questionTone.foreground));
            drawText("?", x - 4, -6, 14, { fontSize: 14, bold: true, color: theme.colors.textOnAccent });
          }
          if (showUnread) {
            canvas.drawCircle(cardWidth - 10, 40, 4, fillPaint(theme.colors.accent));
          }
          canvas.save();
          canvas.clipRect(Skia.XYWHRect(10, 8, cardWidth - 20, CARD_HEIGHT - 16), ClipOp.Intersect, true);
          canvas.drawCircle(18, 21, 5, fillPaint(markerFill));
          const headerRight = cardWidth - 16 - activityBadges.length * 52;
          if (hasScheduledExecution) {
            const path = Skia.Path.MakeFromSVGString("M7.5 1A6.5 6.5 0 1 0 7.5 14A6.5 6.5 0 1 0 7.5 1M7.5 3.5V7.5L10 9");
            if (path) {
              canvas.save();
              canvas.translate(headerRight - 15, 14);
              canvas.drawPath(path, strokePaint(theme.colors.controlAccent, 1.2));
              canvas.restore();
              path.dispose();
            }
          }
          drawText(header, 31, 14, Math.max(30, headerRight - 37 - (hasScheduledExecution ? 20 : 0)), {
            fontSize: bodyFontSize,
            color: cardMutedTextColor,
          });
          drawText(title, 16, 34, contentWidth, {
            fontSize: titleFontSize,
            bold: true,
            color: theme.board.textPrimary,
          });
          messageLines.forEach((line, lineIndex) => {
            drawText(line, 16, messageFirstBaseline + lineIndex * messageLineHeight - bodyFontSize, contentWidth, {
              fontSize: bodyFontSize,
              color: cardMutedTextColor,
            });
          });
          canvas.drawLine(16, 88, cardWidth - 16, 88, strokePaint(theme.colors.borderSubtle, theme.borders.thin));
          drawText(footer, 16, 100 - footerSize, answerLabelWidth || Math.max(20, footerRightStart - 24), {
            fontSize: footerSize, bold: Boolean(pendingInput),
            color: pendingInput ? questionTone.foreground : cardMutedTextColor,
          });
          if (answerStatus) {
            drawText(answerStatus, 22 + footer.length * footerSize, 100 - footerSize, answerStatus.length * footerSize + 2, {
              fontSize: footerSize, color: theme.colors.textSecondary,
            });
          }
          activityTrail.forEach((activity, iconIndex) => {
            const x = footerRightStart + iconIndex * 15;
            if (pendingInput && x < 20 + answerLabelWidth) return;
            drawFooterIcon(
              activity.kind,
              x,
              activity.active ? theme.colors.activityActive : theme.colors.borderStrong,
            );
          });
          drawFooterIcon("subagent", subagentIconX, cardMutedTextColor);
          drawText(subagentText, cardWidth - 16 - subagentTextWidth, 100 - bodyFontSize, subagentTextWidth + 1, {
            fontSize: bodyFontSize,
            color: cardMutedTextColor,
          });
          canvas.restore();
          activityBadges.forEach((badge, badgeIndex) => {
            const centerX = cardWidth + 2 - (activityBadges.length - badgeIndex - 1) * 54;
            const centerY = -3;
            canvas.drawCircle(centerX, centerY, 18, fillPaint(theme.colors.activityActive, 0.22));
            canvas.drawCircle(centerX, centerY, 15, fillPaint(theme.colors.surfaceRaised));
            if (badge.image) {
              canvas.save();
              canvas.clipRRect(Skia.RRectXY(Skia.XYWHRect(centerX - 13, centerY - 13, 26, 26), 13, 13),
                ClipOp.Intersect, true);
              canvas.drawImageRect(badge.image,
                Skia.XYWHRect(0, 0, badge.image.width(), badge.image.height()),
                Skia.XYWHRect(centerX - 13, centerY - 13, 26, 26), fillPaint("#ffffff"));
              canvas.restore();
            } else {
              drawText([...badge.orchestrator.name.trim()][0] || "?", centerX - 9, centerY - 10, 18,
                { fontSize: 15, bold: true, color: theme.board.textPrimary });
            }
            canvas.drawCircle(centerX, centerY, 15, strokePaint(theme.colors.activityActive, 2.8));
            const stateColor = badge.status === "failed" ? theme.colors.dangerTextStrong
              : badge.status === "running" ? theme.colors.activityActive : theme.board.textMuted;
            canvas.drawCircle(centerX + 12, centerY + 12, 4, fillPaint(stateColor));
            const stateLabel = badge.status === "running" ? badge.label : activityStatusText(badge.status);
            drawText(badge.count > 1 ? `${stateLabel}${badge.count}` : stateLabel, centerX - 28, 16, 56,
              { fontSize: 9, bold: true, color: theme.board.textMuted });
          });
          // カード枠と影が矩形の外へはみ出すため、記録範囲に余白を持たせる。
        },
        activityBadges.length || pendingInput
          ? Skia.XYWHRect(-24, -24, cardWidth + 58, cardHeight + 34)
          : Skia.XYWHRect(-2, -2, cardWidth + 8, cardHeight + 10),
      ),
    [
      // activityTrailは内容ベースのactivityTrailKeyで代表する(参照は毎回変わるため)。
      activityTrailKey,
      activityBadgeKey,
      pendingInput,
      blocking,
      questionTone,
      answerStatus,
      footerSize,
      answerLabelWidth,
      bodyFontSize,
      boardImage,
      cardHeight,
      cardMutedTextColor,
      cardWidth,
      contentWidth,
      detail,
      footer,
      footerRightStart,
      header,
      hasScheduledExecution,
      isSession,
      isResponding,
      markerFill,
      messageFirstBaseline,
      messageLineHeight,
      messageLines,
      showUnread,
      subagentIconX,
      subagentText,
      subagentTextWidth,
      title,
      titleFontSize,
      theme,
    ],
  );

  return (
    <Group transform={transform}>
      {blocking && (
        <RoundedRect x={0} y={0} width={cardWidth} height={cardHeight} r={14}
          style="stroke" strokeWidth={7} color={theme.colors.warningBorderStrong} opacity={attentionOpacity}>
          <BlurMask blur={5} style="normal" />
        </RoundedRect>
      )}
      <Picture picture={picture} />
      {isSession && item.needsAttention && !blocking ? (
        <RoundedRect
          x={4} y={4} width={cardWidth - 8} height={cardHeight - 8} r={11}
          style="stroke" strokeWidth={5}
          color={theme.colors.warningBorderStrong} opacity={attentionOpacity}
        />
      ) : null}
      {selected ? (
        <RoundedRect
          x={0} y={0} width={cardWidth} height={cardHeight} r={14}
          style="stroke" strokeWidth={theme.borders.focus}
          color={theme.colors.accent} opacity={selectionOpacity}
        />
      ) : null}
    </Group>
  );
});

type SkiaMiniBoardScreenProps = {
  ref?: Ref<SkiaBoardPopupHandle>;
  onStartNewSessionInDirectory: (directory: string) => void;
  openSessionHistoryPopup: (params: {
    backendId?: string;
    sessionId: string;
    source: LlmSessionSource;
    directory?: string;
    origin?: SessionPopupOrigin;
  }) => void;
  voicePlayback?: VoiceConversationPlayback;
  pendingVoiceOrchestratorId?: string;
  onVoiceNavigationHandled?: (id: string) => void;
};

export function SkiaMiniBoardScreen({
  ref,
  onStartNewSessionInDirectory,
  openSessionHistoryPopup,
  voicePlayback,
  pendingVoiceOrchestratorId = "",
  onVoiceNavigationHandled,
}: SkiaMiniBoardScreenProps) {
  const { theme, themeId } = useVisualTheme();
  const screenStyles = screenStylesByTheme[themeId];
  const reduceMotion = useReduceMotionEnabled();
  const canvasHostRef = useRef<View | null>(null);
  const selectionOpacity = useSharedValue(1);
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const { activeScreen, openDrawer, unreadCount, drawerOpen } = useAppShell();
  const unreadBadgeOpacity = useRef(new Animated.Value(1)).current;
  const [completionFlashing, setCompletionFlashing] = useState(false);
  const runnerWebSocketManager = useRunnerWebSocketManager();
  useEffect(() => {
    let flash: Animated.CompositeAnimation | undefined;
    const reset = () => {
      const current = flash;
      flash = undefined;
      current?.stop();
      unreadBadgeOpacity.setValue(1);
      setCompletionFlashing(false);
    };
    // Sound consumes this same live event; HTTP unread reconciliation must not delay attention.
    const unsubscribe = runnerWebSocketManager.subscribe({ channel: "llm", op: "turn_completed_notification" }, (message) => {
      if (activeScreen !== "skia_board" || reduceMotion !== false || AppState.currentState !== "active") return;
      const payload = message.payload && typeof message.payload === "object"
        ? message.payload as Record<string, unknown> : {};
      if (!parseOptionalSessionId(message.sessionId || message.threadId || payload.sessionId || payload.threadId)) return;
      reset();
      setCompletionFlashing(true);
      const animation = Animated.sequence([
        Animated.timing(unreadBadgeOpacity, { toValue: 0.5, duration: 80, useNativeDriver: USE_NATIVE_ANIMATION_DRIVER }),
        Animated.timing(unreadBadgeOpacity, { toValue: 1, duration: 120, useNativeDriver: USE_NATIVE_ANIMATION_DRIVER }),
        Animated.timing(unreadBadgeOpacity, { toValue: 0.5, duration: 80, useNativeDriver: USE_NATIVE_ANIMATION_DRIVER }),
        Animated.timing(unreadBadgeOpacity, { toValue: 1, duration: 120, useNativeDriver: USE_NATIVE_ANIMATION_DRIVER }),
      ]);
      flash = animation;
      animation.start(() => {
        if (flash === animation) reset();
      });
    });
    const subscription = AppState.addEventListener("change", reset);
    return () => {
      unsubscribe();
      subscription.remove();
      reset();
    };
  }, [activeScreen, reduceMotion, runnerWebSocketManager, unreadBadgeOpacity]);
  const activeScreenRef = useRef(activeScreen);
  activeScreenRef.current = activeScreen;
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [consultationOpen, setConsultationOpen] = useState(false);
  const [voiceControlSignal, setVoiceControlSignal] = useState<AbortSignal | undefined>();
  const [voiceTargetId, setVoiceTargetId] = useState("");
  const [voiceOpenSequence, setVoiceOpenSequence] = useState(0);
  const hasVoicePlayback = Boolean(voicePlayback);
  useEffect(() => {
    if (!pendingVoiceOrchestratorId || activeScreen !== "skia_board" || !hasVoicePlayback) return;
    setVoiceControlSignal(getPendingVoiceControlSignal());
    setVoiceTargetId(pendingVoiceOrchestratorId);
    setVoiceOpenSequence((current) => current + 1);
    setVoiceOpen(true);
    onVoiceNavigationHandled?.(pendingVoiceOrchestratorId);
  }, [activeScreen, hasVoicePlayback, onVoiceNavigationHandled, pendingVoiceOrchestratorId]);
  useEffect(() => {
    if (activeScreen !== "skia_board") { setVoiceOpen(false); setConsultationOpen(false); }
  }, [activeScreen]);
  const { runnerUrl, runnerToken, sanitizeTextForTts, handleAssistantAudioButtonPress } = useChatScreen();
  const { activities, orchestrators } = useOrchestratorActivities(runnerUrl, runnerToken, true);
  const voiceUnreadCount = hasVoicePlayback && !voiceOpen
    ? orchestrators.reduce((sum, item) => sum + (item.unreadCount || 0), 0) : 0;
  const { registeredDirectories } = useConversation();
  const {
    directorySync,
    items,
    sections,
    links,
    cardTextScale,
    setBoardCardTextScale,
    moveBoardCard,
    moveBoardItems,
    addBoardSection,
    updateBoardSection,
    removeBoardSection,
    removeBoardDirectory,
    removeBoardFile,
    hasBoardFile,
    updateBoardCardAppearance,
    tidyBoard,
  } = useSkiaMiniChatSessions();
  const attentionOpacity = useSharedValue(1);
  const attentionTargets = useMemo(() => items.flatMap((item, index) =>
    item.kind === "session" && item.needsAttention
      ? [{ index, cardId: item.cardId, title: item.title, blocking: item.pendingInput === "blocking" }] : []
  ), [items]);
  const pulseAttention = activeScreen === "skia_board" && reduceMotion === false && attentionTargets.length > 0;
  useEffect(() => {
    if (!pulseAttention) return;
    attentionOpacity.value = withRepeat(withTiming(0.25, { duration: 650 }), -1, true);
    return () => {
      cancelAnimation(attentionOpacity);
      attentionOpacity.value = 1;
    };
  }, [attentionOpacity, pulseAttention]);
  const activityImages = useRef(new Map<string, { image: SkImage | null; version: number }>());
  const activityImageVersion = useRef(0);
  const activityPlacement = useMemo(() => {
    const placement = placeOrchestratorActivities(activities, items, orchestrators);
    const badges = [...placement.global, ...Array.from(placement.cards.values()).flat()];
    for (const badge of badges) {
      const icon = badge.orchestrator.icon;
      if (!icon) continue;
      if (!activityImages.current.has(icon)) {
        let image: SkImage | null = null;
        const base64 = icon.match(/^data:image\/(?:png|jpeg|webp);base64,(.+)$/)?.[1];
        if (base64) {
          try {
            const data = Skia.Data.fromBase64(base64);
            image = Skia.Image.MakeImageFromEncoded(data);
            data.dispose();
          } catch { /* Invalid images use the initial fallback. */ }
        }
        activityImages.current.set(icon, { image, version: ++activityImageVersion.current });
      }
      const cached = activityImages.current.get(icon)!;
      badge.image = cached.image;
      badge.imageVersion = cached.version;
    }
    return placement;
  }, [activities, items, orchestrators]);
  useEffect(() => {
    const icons = new Set([
      ...activityPlacement.global,
      ...Array.from(activityPlacement.cards.values()).flat(),
    ].map((badge) => badge.orchestrator.icon).filter(Boolean));
    for (const [icon, cached] of activityImages.current) {
      if (icons.has(icon)) continue;
      cached.image?.dispose();
      activityImages.current.delete(icon);
    }
  }, [activityPlacement]);
  useEffect(() => () => {
    for (const cached of activityImages.current.values()) cached.image?.dispose();
    activityImages.current.clear();
  }, []);
  const [sessionContextMenuTarget, setSessionContextMenuTarget] = useState<SessionContextMenuTarget | null>(null);
  const [selectedCardId, setSelectedCardId] = useState("");
  const [selectedSectionId, setSelectedSectionId] = useState("");
  const [editingSectionId, setEditingSectionId] = useState("");
  const [appearanceTarget, setAppearanceTarget] = useState<SkiaBoardAppearanceTarget | null>(null);
  const [tool, setTool] = useState<"select" | "section">("select");
  const [boardMenuOpen, setBoardMenuOpen] = useState(false);
  const [fileMenuRootDir, setFileMenuRootDir] = useState("");
  const [pendingFileAction, setPendingFileAction] = useState<{
    item: Extract<SkiaMiniBoardItem, { kind: "file" }>;
    action: "open" | "menu";
  } | null>(null);
  const [runnerMedia, setRunnerMedia] = useState<RunnerMediaFile | null>(null);
  const [runnerFileViewerTarget, setRunnerFileViewerTarget] = useState<RunnerFileViewerTarget | null>(null);
  const [viewport, setViewport] = useState({ width: windowWidth, height: windowHeight });
  const openAppearanceEditor = useCallback((item: Exclude<SkiaMiniBoardItem, SkiaMiniChatSession>) => {
    setAppearanceTarget({
      cardId: item.cardId,
      name: item.name,
      rootPath: item.kind === "file" ? item.rootDir : item.directory,
      displayNameOverride: item.displayNameOverride,
      imagePath: item.imagePath,
    });
  }, []);
  const cardWidth = Math.max(
    SKIA_BOARD_MIN_CARD_WIDTH,
    Math.min(270, (viewport.width - BOARD_PADDING * 2 - CARD_GAP) / 2)
  );
  const positions = useSharedValue<CardPosition[]>([]);
  const sectionRects = useSharedValue<SkiaBoardSectionRect[]>([]);
  const draftSection = useSharedValue<SkiaBoardSectionRect>(EMPTY_DRAFT_SECTION);
  const boardX = useSharedValue(0);
  const boardY = useSharedValue(0);
  const scale = useSharedValue(1);
  const doubleTapZoomTargets = useSharedValue<{ nextScale: number; alternateScale: number } | null>(null);
  const { markViewportInteraction, persistViewport } = useSkiaBoardViewportPersistence({
    x: boardX, y: boardY, scale,
  });
  const gestureStartX = useSharedValue(0);
  const gestureStartY = useSharedValue(0);
  const gestureStartScale = useSharedValue(1);
  const pinchBoardX = useSharedValue(0);
  const pinchBoardY = useSharedValue(0);
  const activeCardIndex = useSharedValue(-1);
  const activeCardId = useSharedValue("");
  const activeCardX = useSharedValue(0);
  const activeCardY = useSharedValue(0);
  const selectedCardIndex = useSharedValue(-1);
  const selectedSectionIndex = useSharedValue(-1);
  const activeSectionGesture = useSharedValue<ActiveSectionGesture | null>(null);
  const toolMode = useSharedValue<"select" | "section">("select");
  const touchSequenceHadMultiplePointers = useSharedValue(false);
  const panStartScreenX = useSharedValue(0);
  const panStartScreenY = useSharedValue(0);

  // カメラ慣性: パン・ピンチ共通の1経路。画面上の基準点(focal)とscaleをwithDecayで
  // 減衰させ、boardX/boardY = focal - anchor * scale の関係で追従させる。anchorは
  // 慣性開始時のfocalが指すボード座標なので、scaleが減衰してもfocal点のズーム
  // 不変性が保たれる。パンはscale速度0の特殊ケースにすぎない。
  const cameraInertiaCount = useSharedValue(0);
  const cameraFocalX = useSharedValue(0);
  const cameraFocalY = useSharedValue(0);
  const cameraAnchorX = useSharedValue(0);
  const cameraAnchorY = useSharedValue(0);
  const pinchMomentum = useSharedValue<PinchMomentum>(EMPTY_PINCH_MOMENTUM);
  // ピンチ終了後に残った指の基準位置(スロップ判定用)。x/yはtracked=trueの時のみ有効。
  const remainingTouchTracked = useSharedValue(false);
  const remainingTouchStartX = useSharedValue(0);
  const remainingTouchStartY = useSharedValue(0);

  const stopCameraMotion = useCallback(() => {
    "worklet";
    cameraInertiaCount.value = 0;
    cancelAnimation(cameraFocalX);
    cancelAnimation(cameraFocalY);
    cancelAnimation(boardX);
    cancelAnimation(boardY);
    cancelAnimation(scale);
  }, [boardX, boardY, cameraFocalX, cameraFocalY, cameraInertiaCount, scale]);

  const startCameraInertia = useCallback(
    (focalX: number, focalY: number, velocityX: number, velocityY: number, scaleVelocity: number) => {
      "worklet";
      // 指を止めて離した時の測定ジッター程度の速度では滑らせない(フリックとの区別)。
      // しきい値未満の成分は0として扱い、パン・ピンチ共通で同じ判定を通す。
      const hasPanVelocity =
        velocityX * velocityX + velocityY * velocityY >= CAMERA_INERTIA_MIN_SPEED * CAMERA_INERTIA_MIN_SPEED;
      const hasScaleVelocity = Math.abs(scaleVelocity) >= CAMERA_INERTIA_MIN_SCALE_SPEED;
      if (!hasPanVelocity && !hasScaleVelocity) return;
      const settle = (finished?: boolean) => {
        if (finished) {
          cameraInertiaCount.value = Math.max(0, cameraInertiaCount.value - 1);
        }
      };
      cameraAnchorX.value = (focalX - boardX.value) / scale.value;
      cameraAnchorY.value = (focalY - boardY.value) / scale.value;
      cameraFocalX.value = focalX;
      cameraFocalY.value = focalY;
      cameraInertiaCount.value = hasScaleVelocity ? 3 : 2;
      cameraFocalX.value = withDecay({ velocity: hasPanVelocity ? velocityX : 0 }, settle);
      cameraFocalY.value = withDecay({ velocity: hasPanVelocity ? velocityY : 0 }, settle);
      if (hasScaleVelocity) {
        scale.value = withDecay({ velocity: scaleVelocity, clamp: [MIN_SCALE, MAX_SCALE] }, settle);
      }
    },
    [boardX, boardY, cameraAnchorX, cameraAnchorY, cameraFocalX, cameraFocalY, cameraInertiaCount, scale],
  );

  // 慣性中だけfocal/scaleの減衰からカメラ位置を導出する。
  useAnimatedReaction(
    () =>
      cameraInertiaCount.value > 0
        ? {
            x: cameraFocalX.value - cameraAnchorX.value * scale.value,
            y: cameraFocalY.value - cameraAnchorY.value * scale.value,
          }
        : null,
    (position) => {
      if (!position) return;
      boardX.value = position.x;
      boardY.value = position.y;
    },
    [boardX, boardY, cameraAnchorX, cameraAnchorY, cameraFocalX, cameraFocalY, cameraInertiaCount, scale],
  );
  useAnimatedReaction(
    () => cameraInertiaCount.value,
    (count, previousCount) => {
      if (count === 0 && Number(previousCount) > 0) {
        runOnJS(persistViewport)(
          cameraFocalX.value - cameraAnchorX.value * scale.value,
          cameraFocalY.value - cameraAnchorY.value * scale.value,
          scale.value
        );
      }
    },
    [cameraAnchorX, cameraAnchorY, cameraFocalX, cameraFocalY, cameraInertiaCount, persistViewport, scale]
  );

  // ドラッグ・ピンチの入力反映のフレーム駆動化。タッチイベントはvsyncと位相が揃わず、
  // onUpdateで直接カメラへ反映すると「更新0回のフレーム」と「2回のフレーム」が混ざって
  // ガクつく(慣性=withDecayが滑らかなのはフレーム駆動のため)。onUpdateは目標値を
  // 書くだけにし、毎フレーム1回ここでboardX/boardY/scaleとドラッグ中カード座標へ
  // 反映して、カメラ更新経路を慣性と同じフレーム駆動に揃える。
  const cameraTargetX = useSharedValue(0);
  const cameraTargetY = useSharedValue(0);
  const cameraTargetScale = useSharedValue(1);
  const cameraTargetDirty = useSharedValue(false);
  const cardDragDirty = useSharedValue(false);
  const gestureFrameLoopRequested = useSharedValue(false);

  const flushGestureTargets = useCallback(() => {
    "worklet";
    if (cameraTargetDirty.value) {
      cameraTargetDirty.value = false;
      boardX.value = cameraTargetX.value;
      boardY.value = cameraTargetY.value;
      scale.value = cameraTargetScale.value;
    }
    if (cardDragDirty.value) {
      cardDragDirty.value = false;
      const index = activeCardIndex.value;
      if (index >= 0) {
        const x = activeCardX.value;
        const y = activeCardY.value;
        positions.modify((value) => {
          value[index] = { x, y };
          return value;
        });
      }
    }
  }, [
    activeCardIndex,
    activeCardX,
    activeCardY,
    boardX,
    boardY,
    cameraTargetDirty,
    cameraTargetScale,
    cameraTargetX,
    cameraTargetY,
    cardDragDirty,
    positions,
    scale,
  ]);

  const gestureFrameLoop = useFrameCallback(flushGestureTargets, false);
  const setGestureFrameLoopActive = useCallback((active: boolean) => {
    gestureFrameLoop.setActive(active);
  }, [gestureFrameLoop]);
  const requestGestureFrameLoop = useCallback(() => {
    "worklet";
    if (gestureFrameLoopRequested.value) return;
    gestureFrameLoopRequested.value = true;
    runOnJS(setGestureFrameLoopActive)(true);
  }, [gestureFrameLoopRequested, setGestureFrameLoopActive]);
  const releaseGestureFrameLoop = useCallback(() => {
    "worklet";
    // 停止前に未反映の目標値を適用し、最終フレームの座標整合を保証する。
    flushGestureTargets();
    if (!gestureFrameLoopRequested.value) return;
    gestureFrameLoopRequested.value = false;
    runOnJS(setGestureFrameLoopActive)(false);
  }, [flushGestureTargets, gestureFrameLoopRequested, setGestureFrameLoopActive]);

  const titleFontSize = theme.typography.small.fontSize * cardTextScale;
  const bodyFontSize = theme.typography.micro.fontSize * cardTextScale;
  const sectionLabelParagraphs = useMemo(
    () =>
      sections.map((section) =>
        createBoardParagraph(section.label, 1000, {
          color: section.id === selectedSectionId ? theme.colors.accentStrong : theme.board.textMuted,
          fontSize: theme.typography.small.fontSize,
          bold: true,
        }),
      ),
    [sections, selectedSectionId, theme],
  );

  // ボードステート(col/row)から画面座標を再構築する。ドラッグ中はSharedValueのみが
  // 動き、ドラッグ終了時のcommitでステートへ反映されるため、同値の再適用になる。
  const positionsKey = useMemo(() => items.map((item) => `${item.cardId}:${item.col}:${item.row}`).join("|"), [items]);
  // 描画前(useLayoutEffect)に反映し、原点に一瞬固まって見えるフレームを避ける。
  const appliedPositionsKeyRef = useRef("");
  useLayoutEffect(() => {
    const key = `${cardWidth}|${positionsKey}`;
    if (appliedPositionsKeyRef.current === key) return;
    appliedPositionsKeyRef.current = key;
    positions.value = items.map((item) => cardPositionFromGrid(item.col, item.row, cardWidth));
  }, [cardWidth, items, positions, positionsKey]);

  const renderedSectionRects = useMemo(
    () => sections.map((section) => sectionRectFromGrid(section, cardWidth)),
    [cardWidth, sections],
  );
  useLayoutEffect(() => {
    sectionRects.value = renderedSectionRects;
    selectedSectionIndex.value = sections.findIndex((section) => section.id === selectedSectionId);
  }, [renderedSectionRects, sectionRects, sections, selectedSectionId, selectedSectionIndex]);

  // 選択はcardIdを正とし、カード追加・並べ替え時もworklet側indexを同期する。
  const cardIdsKey = useMemo(() => items.map((item) => item.cardId).join("|"), [items]);
  useLayoutEffect(() => {
    const index = items.findIndex((item) => item.cardId === selectedCardId);
    selectedCardIndex.value = index;
    if (index < 0) setSelectedCardId("");
  }, [cardIdsKey, items, selectedCardId, selectedCardIndex]);
  // worklet内でindex→cardIdを引くための軽量スナップショット(文字列のみ)。
  // itemsのidentityではなくカード集合キーに依存させ、内容だけの更新(ラベル・
  // メッセージ等)ではgesturesが再構築されないようにする。
  const cardIds = useMemo(
    () => items.map((item) => item.cardId),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cardIdsKeyがitemsのカード集合を代表する
    [cardIdsKey]
  );
  const cardHeights = useMemo(
    () => items.map((item) => skiaBoardCardHeight(item.kind)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cardIdがカード種別を含む
    [cardIdsKey]
  );
  // runOnJS側のハンドラは最新itemsをrefで参照し、itemsのidentity変化でハンドラ
  // (ひいてはgestures)が再構築されないようにする。positionsの再構築(下の
  // useLayoutEffect)と同じpaint前タイミングで更新し、キュー済みのtap/longPressが
  // 「新しいpositionsのindex」で「古いitems」を引く窓を作らない。
  const itemsRef = useRef(items);
  useLayoutEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useImperativeHandle(ref, () => ({
    resolveCloseTarget: async ({ backendId, sessionId }) => {
      if (activeScreen !== "skia_board") return null;
      const findSessionIndex = () => itemsRef.current.findIndex((item) => item.kind === "session"
        && item.backendId === backendId && item.sessionId === sessionId);
      const host = canvasHostRef.current;
      if (findSessionIndex() < 0 || !host) return null;
      stopCameraMotion();
      const bounds = await new Promise<{ x: number; y: number; width: number; height: number }>((resolve) => {
        host.measureInWindow((x, y, width, height) => resolve({ x, y, width, height }));
      });
      if (!canvasHostRef.current || activeScreenRef.current !== "skia_board") return null;
      const index = findSessionIndex();
      const item = itemsRef.current[index];
      const position = positions.value[index];
      if (!item || !position) return null;
      const x = boardX.value + position.x * scale.value;
      const y = boardY.value + position.y * scale.value;
      const width = cardWidth * scale.value;
      const height = skiaBoardCardHeight(item.kind) * scale.value;
      const visible = bounds.width > 0 && bounds.height > 0
        && x >= 0 && y >= 0 && x + width <= bounds.width && y + height <= bounds.height;
      return {
        rect: visible ? { x: bounds.x + x, y: bounds.y + y, width, height } : null,
        onComplete: () => {
          if (!canvasHostRef.current || activeScreenRef.current !== "skia_board") return;
          const currentIndex = findSessionIndex();
          if (currentIndex < 0) return;
          toolMode.value = "select";
          setTool("select");
          selectedSectionIndex.value = -1;
          setSelectedSectionId("");
          selectedCardIndex.value = currentIndex;
          setSelectedCardId(itemsRef.current[currentIndex].cardId);
          cancelAnimation(selectionOpacity);
          selectionOpacity.value = 1;
          if (theme.motion.popupTransition === "flash-blink" && reduceMotion === false) {
            selectionOpacity.value = withSequence(
              withTiming(0.1, { duration: 60 }), withTiming(1, { duration: 60 }),
              withTiming(0.2, { duration: 60 }), withTiming(1, { duration: 100 }),
            );
          }
        },
      };
    },
  }), [activeScreen, boardX, boardY, cardWidth, positions, reduceMotion, scale,
    selectedCardIndex, selectedSectionIndex, selectionOpacity, stopCameraMotion, theme, toolMode]);

  const selectTool = useCallback((next: "select" | "section") => {
    toolMode.value = next;
    setTool(next);
    if (next === "section") {
      selectedCardIndex.value = -1;
      selectedSectionIndex.value = -1;
      setSelectedCardId("");
      setSelectedSectionId("");
    }
  }, [selectedCardIndex, selectedSectionIndex, toolMode]);

  const showUnavailableFileMenu = useCallback((item: Extract<SkiaMiniBoardItem, { kind: "file" }>) => {
    Alert.alert(
      item.name,
      "ファイルが削除または移動されました。",
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "表示をカスタマイズ",
          onPress: () => openAppearanceEditor(item),
        },
        {
          text: "Skiaボードから除外",
          style: "destructive",
          onPress: () => removeBoardFile(item.rootDir, item.path),
        },
      ]);
    },
    [openAppearanceEditor, removeBoardFile],
  );

  const handleCardTap = useCallback(
    (index: number) => {
      if (index < 0) {
        selectedCardIndex.value = -1;
        setSelectedCardId("");
        return;
      }
      const item = itemsRef.current[index];
      if (!item) return;
      selectedSectionIndex.value = -1;
      setSelectedSectionId("");
      if (item.kind === "file") {
        if (selectedCardId === item.cardId) {
          if (item.unavailable) {
            showUnavailableFileMenu(item);
            return;
          }
          setFileMenuRootDir(item.rootDir);
          setPendingFileAction({ item, action: "open" });
          return;
        }
        selectedCardIndex.value = index;
        setSelectedCardId(item.cardId);
        return;
      }
      if (item.kind === "directory") {
        if (selectedCardId === item.cardId) {
          onStartNewSessionInDirectory(item.directory);
          return;
        }
        selectedCardIndex.value = index;
        setSelectedCardId(item.cardId);
        return;
      }
      if (selectedCardId === item.cardId) {
        // プレビュー用パネルは直接開かず、ドロワーと同じ専用パネルのポップアップで開く
        // (毎オープン時にJSONLからhydrateされ、常に最新の本文になる)。
        openSessionHistoryPopup({
          backendId: item.backendId,
          sessionId: item.sessionId,
          directory: item.directory,
          source: item.source,
          origin: "skia_board",
        });
        return;
      }
      selectedCardIndex.value = index;
      setSelectedCardId(item.cardId);
    },
    [
      onStartNewSessionInDirectory,
      openSessionHistoryPopup,
      selectedCardId,
      selectedCardIndex,
      selectedSectionIndex,
      showUnavailableFileMenu,
    ],
  );

  const handleSectionTap = useCallback(
    (index: number) => {
      selectedCardIndex.value = -1;
      setSelectedCardId("");
      selectedSectionIndex.value = index;
      setSelectedSectionId(sections[index]?.id || "");
    },
    [sections, selectedCardIndex, selectedSectionIndex],
  );

  // ドラッグ終了時に画面座標をグリッド単位へ戻してボードステートへ保存する。
  // ドラッグ中に候補が増減してindexがずれても別セッションを上書きしないよう、
  // 対象と座標はドラッグ開始時のカードに紐づけ、候補の増減後もindexから引き直さない。
  const commitCardPosition = useCallback(
    (cardId: string, x: number, y: number) => {
      if (!cardId) return;
      const grid = gridFromCardPosition(x, y, cardWidth);
      moveBoardCard(cardId, grid.col, grid.row);
    },
    [cardWidth, moveBoardCard],
  );

  const commitSectionMove = useCallback(({ targets, dx, dy }: SectionMove) => {
    moveBoardItems(
      targets.sections.map(({ rect }) => rect.id),
      targets.cards.map(({ id }) => id),
      dx / (cardWidth + CARD_GAP),
      dy / (CARD_HEIGHT + CARD_GAP),
    );
  }, [cardWidth, moveBoardItems]);

  const commitSectionResize = useCallback((rect: SkiaBoardSectionRect) => {
    updateBoardSection(rect.id, gridFromSectionRect(rect, cardWidth));
  }, [cardWidth, updateBoardSection]);

  const commitNewSection = useCallback(
    (rect: SkiaBoardSectionRect) => {
      if (rect.width < SKIA_BOARD_MIN_SECTION_SIZE || rect.height < SKIA_BOARD_MIN_SECTION_SIZE) return;
      const id = `section:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
      const grid = gridFromSectionRect(rect, cardWidth);
      addBoardSection({
        id,
        label: "セクション",
        ...grid,
        color: DEFAULT_SECTION_COLOR,
        opacity: 0.2,
        borderOnly: false,
      });
      setSelectedSectionId(id);
      setSelectedCardId("");
      toolMode.value = "select";
      setTool("select");
    },
    [addBoardSection, cardWidth, toolMode],
  );

  const openCardContextMenu = useCallback(
    (index: number) => {
      const item = itemsRef.current[index];
      if (!item) return;
      if (item.kind === "session") {
        setSessionContextMenuTarget({
          backendId: item.backendId,
          sessionId: item.sessionId,
          source: item.source,
          directory: item.directory,
          title: item.title,
        });
        return;
      }
      if (item.kind === "directory") {
        Alert.alert(item.name, item.directory, [
          { text: "キャンセル", style: "cancel" },
          {
            text: "表示をカスタマイズ",
            onPress: () => openAppearanceEditor(item),
          },
          {
            text: "削除",
            style: "destructive",
            onPress: () => removeBoardDirectory(item.directory),
          },
        ]);
        return;
      }
      if (item.unavailable) {
        showUnavailableFileMenu(item);
        return;
      }
      Alert.alert(item.name, item.path, [
        { text: "キャンセル", style: "cancel" },
        {
          text: "表示をカスタマイズ",
          onPress: () => openAppearanceEditor(item),
        },
        {
          text: "ファイル操作",
          onPress: () => {
            setFileMenuRootDir(item.rootDir);
            setPendingFileAction({ item, action: "menu" });
          },
        },
      ]);
    },
    [openAppearanceEditor, removeBoardDirectory, showUnavailableFileMenu],
  );

  const openSectionContextMenu = useCallback(
    (index: number) => {
      const section = sections[index];
      if (!section) return;
      selectedCardIndex.value = -1;
      selectedSectionIndex.value = index;
      setSelectedCardId("");
      setSelectedSectionId(section.id);
      setEditingSectionId(section.id);
    },
    [sections, selectedCardIndex, selectedSectionIndex],
  );

  const confirmRemoveSection = useCallback(
    (section: { id: string }) => {
      setEditingSectionId("");
      Alert.alert("セクションを削除", "このセクションをボードから削除しますか?", [
        { text: "キャンセル", style: "cancel" },
        {
          text: "削除",
          style: "destructive",
          onPress: () => {
            removeBoardSection(section.id);
            setSelectedSectionId("");
            selectedSectionIndex.value = -1;
          },
        },
      ]);
    },
    [removeBoardSection, selectedSectionIndex],
  );

  const showInfoToast = useCallback((textRaw: unknown) => {
    const text = String(textRaw || "").trim();
    if (text) Alert.alert("完了", text);
  }, []);
  const getPathLabel = useCallback((pathRaw: unknown) => {
    const path = normalizeRunnerPath(pathRaw);
    return path.split("/").filter(Boolean).pop() || path || "file";
  }, []);
  const refreshBoardFile = useCallback(async () => {}, []);
  const {
    renameTarget,
    requestRename,
    cancelRename,
    renameFile,
    renameFileTarget,
    editTarget,
    requestEdit,
    cancelEdit,
    writeFileContent,
    autoSaveFileContent,
    deleteFile,
  } = useWorkspaceFileMutations({
    runnerUrl,
    runnerToken,
    rootDirectory: fileMenuRootDir,
    refreshChangedFiles: refreshBoardFile,
    showInfoToast,
  });
  const speakFileText = useCallback((text: string, target: WorkspaceFileTarget) => {
    const content = sanitizeTextForTts(text);
    if (!content) {
      showInfoToast(`読み上げるテキストがありません: ${target.path}`);
      return;
    }
    void handleAssistantAudioButtonPress({
      id: `skia-board-file-tts:${target.path}`,
      role: "assistant",
      content,
    });
  }, [handleAssistantAudioButtonPress, sanitizeTextForTts, showInfoToast]);

  useEffect(() => {
    const pending = pendingFileAction;
    const file = pending?.item;
    if (!file || fileMenuRootDir !== file.rootDir) return;
    setPendingFileAction(null);
    const params = {
      filePathRaw: file.path,
      fileNameRaw: getPathLabel(file.path),
      runnerUrl,
      runnerToken,
      rootDir: file.rootDir,
      allowExecute: true,
      allowMutate: true,
      getPathLabel,
      showInfoToast,
      onOpenMedia: setRunnerMedia,
      onOpenFile: setRunnerFileViewerTarget,
      onSpeakText: speakFileText,
      onRequestRename: requestRename,
      onRequestEdit: requestEdit,
      onRequestDelete: deleteFile,
      onRenameFile: renameFileTarget,
      skiaBoard: {
        hasFile: hasBoardFile,
        removeFile: removeBoardFile,
      },
    };
    if (pending.action === "open") {
      openRunnerFile(params);
    } else {
      openRunnerFileContextMenu(params);
    }
  }, [
    deleteFile,
    fileMenuRootDir,
    getPathLabel,
    hasBoardFile,
    pendingFileAction,
    removeBoardFile,
    renameFileTarget,
    requestEdit,
    requestRename,
    runnerToken,
    runnerUrl,
    showInfoToast,
    speakFileText,
  ]);

  const boardTranslate = useDerivedValue(() => [
    { translateX: boardX.value },
    { translateY: boardY.value },
  ]);
  const boardScale = useDerivedValue(() => [{ scale: scale.value }]);

  const animateViewport = useCallback((x: number, y: number, nextScale: number, animation: WithTimingConfig) => {
    "worklet";
    // An unchanged axis can finish immediately. Save only after a moving axis finishes.
    const zoom = scale.value !== nextScale;
    const panX = boardX.value !== x;
    const save = (finished?: boolean) => {
      if (finished) runOnJS(persistViewport)(x, y, nextScale);
    };
    scale.value = withTiming(nextScale, animation, zoom ? save : undefined);
    boardX.value = withTiming(x, animation, !zoom && panX ? save : undefined);
    boardY.value = withTiming(y, animation, !zoom && !panX ? save : undefined);
  }, [boardX, boardY, persistViewport, scale]);

  const focusAttention = (cardId: string, frame: LayoutRectangle) => {
    const index = itemsRef.current.findIndex((item) => item.cardId === cardId && item.kind === "session" && item.needsAttention);
    if (index < 0) return;
    markViewportInteraction();
    runOnUI(() => {
      const position = positions.value[index];
      if (!position) return;
      stopCameraMotion();
      const nextScale = Math.max(MIN_SCALE, Math.min(scale.value, frame.width / cardWidth, frame.height / CARD_HEIGHT));
      if (nextScale !== scale.value) doubleTapZoomTargets.value = null;
      const x = frame.x + frame.width / 2 - (position.x + cardWidth / 2) * nextScale;
      const y = frame.y + frame.height / 2 - (position.y + CARD_HEIGHT / 2) * nextScale;
      animateViewport(x, y, nextScale, reduceMotion === false ? VIEWPORT_ANIMATION : { duration: 0 });
    })();
  };

  const gestures = useMemo(() => {
    const applySectionMove = ({ targets, dx, dy }: SectionMove) => {
      "worklet";
      sectionRects.modify((value) => {
        for (const { index, rect } of targets.sections) {
          if (value[index]?.id === rect.id) value[index] = transformSectionRect(rect, "move", dx, dy);
        }
        return value;
      });
      if (!targets.cards.length) return;
      positions.modify((value) => {
        for (const { index, id, x, y } of targets.cards) {
          if (cardIds[index] === id) value[index] = { x: x + dx, y: y + dy };
        }
        return value;
      });
    };
    const drag = Gesture.Pan()
      .maxPointers(2)
      .minDistance(10)
      .onTouchesDown((event) => {
        runOnJS(markViewportInteraction)();
        // 慣性中に画面へ触れたら、その場でカメラを止める。
        stopCameraMotion();
        remainingTouchTracked.value = false;
        if (event.numberOfTouches === 1) {
          touchSequenceHadMultiplePointers.value = false;
          // シーケンス開始: 目標値を現在のカメラへ同期し、フレーム反映ループを起動。
          cameraTargetX.value = boardX.value;
          cameraTargetY.value = boardY.value;
          cameraTargetScale.value = scale.value;
          requestGestureFrameLoop();
        } else if (event.numberOfTouches > 1) {
          touchSequenceHadMultiplePointers.value = true;
        }
      })
      .onTouchesMove((event) => {
        // ピンチが2本→1本になった後(ピンチ終了後)、残った指の累積移動がスロップを
        // 超えたら2本指時代の速度サンプルを破棄する(意図的なドラッグと判定)。
        // 2本の指は完全同時には離れず離し際に微小なmoveがほぼ必ず入るため、
        // スロップ内の動きではサンプルを保持し、通常のピンチ離しの慣性を殺さない。
        // (速度サンプル自体はnumberOfPointers>=2でしか更新されない。)
        if (!touchSequenceHadMultiplePointers.value || event.numberOfTouches >= 2) return;
        const touch = event.changedTouches[0] || event.allTouches[0];
        if (!touch) return;
        if (!remainingTouchTracked.value) {
          remainingTouchTracked.value = true;
          remainingTouchStartX.value = touch.x;
          remainingTouchStartY.value = touch.y;
          return;
        }
        const deltaX = touch.x - remainingTouchStartX.value;
        const deltaY = touch.y - remainingTouchStartY.value;
        if (
          deltaX * deltaX + deltaY * deltaY
          > PINCH_REMAINING_TOUCH_SLOP * PINCH_REMAINING_TOUCH_SLOP
        ) {
          pinchMomentum.value = EMPTY_PINCH_MOMENTUM;
        }
      })
      .onTouchesUp((event) => {
        // ピンチの慣性は全指が離れた時点で開始する(onTouchesUpのnumberOfTouchesは
        // 残っている指の数)。片指が残っている間はカメラを動かさない。
        if (event.numberOfTouches > 0) return;
        if (!touchSequenceHadMultiplePointers.value) return;
        const momentum = pinchMomentum.value;
        if (Date.now() - momentum.at > PINCH_MOMENTUM_MAX_AGE_MS) return;
        // 離し際の指の転がり(静止→ごく短い高速移動)を弾く: 連続した動きの累積量が
        // 十分ある成分だけを慣性へ採用する。フリックは離す前に大きく動いているので通る。
        const focalValid = momentum.focalDistance >= PINCH_MOMENTUM_MIN_FOCAL_TRAVEL;
        const scaleValid = momentum.scaleDistance >= PINCH_MOMENTUM_MIN_SCALE_TRAVEL;
        if (!focalValid && !scaleValid) return;
        // 慣性のanchor計算が最新のカメラ値を見るよう、未反映の目標値を先に適用する。
        flushGestureTargets();
        startCameraInertia(
          momentum.focalX,
          momentum.focalY,
          focalValid ? momentum.velocityX : 0,
          focalValid ? momentum.velocityY : 0,
          scaleValid ? momentum.scaleVelocity : 0
        );
      })
      .onBegin((event) => {
        panStartScreenX.value = event.x;
        panStartScreenY.value = event.y;
        activeCardIndex.value = -1;
        activeCardId.value = "";
        activeSectionGesture.value = null;
      })
      .onStart(() => {
        flushGestureTargets();
        const x = (panStartScreenX.value - boardX.value) / scale.value;
        const y = (panStartScreenY.value - boardY.value) / scale.value;

        for (let index = cardIds.length - 1; index >= 0; index -= 1) {
          const position = positions.value[index];
          if (pointIsInsideCard(position, cardWidth, cardHeights[index], x, y)) {
            if (toolMode.value === "section") {
              activeSectionGesture.value = { action: "blocked" };
            } else if (selectedCardIndex.value === index) {
              activeCardIndex.value = index;
              activeCardId.value = cardIds[index] || "";
              gestureStartX.value = position.x;
              gestureStartY.value = position.y;
              activeCardX.value = position.x;
              activeCardY.value = position.y;
            } else {
              gestureStartX.value = boardX.value;
              gestureStartY.value = boardY.value;
            }
            return;
          }
        }

        if (toolMode.value === "section") {
          const start = { id: "draft", x, y, width: 0, height: 0 };
          activeSectionGesture.value = { action: "create", start };
          draftSection.value = start;
          return;
        }

        const selectedIndex = selectedSectionIndex.value;
        const selectedRect = sectionRects.value[selectedIndex];
        if (selectedRect) {
          const action = sectionDragActionAtPoint(selectedRect, x, y, scale.value);
          if (action) {
            activeSectionGesture.value = action === "move" ? {
              action,
              targets: sectionMoveTargets(selectedIndex, sectionRects.value, positions.value, cardIds, cardWidth, cardHeights),
              dx: 0,
              dy: 0,
            } : { index: selectedIndex, action, start: selectedRect, current: selectedRect };
            return;
          }
        }
        gestureStartX.value = boardX.value;
        gestureStartY.value = boardY.value;
      })
      .onUpdate((event) => {
        if (event.numberOfPointers > 1) {
          touchSequenceHadMultiplePointers.value = true;
        }
        if (touchSequenceHadMultiplePointers.value) return;
        const index = activeCardIndex.value;
        if (index >= 0) {
          const nextX = gestureStartX.value + event.translationX / scale.value;
          const nextY = gestureStartY.value + event.translationY / scale.value;
          // 目標値だけ更新し、positionsへの反映はフレーム反映ループが毎フレーム1回行う。
          activeCardX.value = nextX;
          activeCardY.value = nextY;
          cardDragDirty.value = true;
          requestGestureFrameLoop();
          return;
        }
        const sectionGesture = activeSectionGesture.value;
        if (sectionGesture) {
          const dx = event.translationX / scale.value;
          const dy = event.translationY / scale.value;
          if (sectionGesture.action === "blocked") return;
          if (sectionGesture.action === "create") {
            const { x, y } = sectionGesture.start;
            draftSection.value = { id: "draft", ...sectionRectFromPoints(x, y, x + dx, y + dy) };
          } else if (sectionGesture.action === "move") {
            const move = { ...sectionGesture, dx, dy };
            applySectionMove(move);
            activeSectionGesture.value = move;
          } else {
            const current = transformSectionRect(sectionGesture.start, sectionGesture.action, dx, dy);
            sectionRects.modify((value) => {
              value[sectionGesture.index] = current;
              return value;
            });
            activeSectionGesture.value = { ...sectionGesture, current };
          }
          return;
        }
        cameraTargetX.value = gestureStartX.value + event.translationX;
        cameraTargetY.value = gestureStartY.value + event.translationY;
        cameraTargetDirty.value = true;
        requestGestureFrameLoop();
      })
      .onEnd((event, success) => {
        flushGestureTargets();
        // ボードのパンだけ慣性を付ける(カードドラッグ・セクション操作・ピンチ系列・
        // システム割込みでキャンセルされた場合は除く)。
        if (!success || touchSequenceHadMultiplePointers.value) return;
        if (activeCardIndex.value >= 0 || activeSectionGesture.value) return;
        startCameraInertia(event.x, event.y, event.velocityX, event.velocityY, 0);
      })
      .onFinalize((_event, success) => {
        // 未反映の目標値を適用してからループを止める(最終座標の整合)。
        releaseGestureFrameLoop();
        if (cameraInertiaCount.value === 0) {
          runOnJS(persistViewport)(boardX.value, boardY.value, scale.value);
        }
        const index = activeCardIndex.value;
        const cardId = activeCardId.value;
        const x = activeCardX.value;
        const y = activeCardY.value;
        const sectionGesture = activeSectionGesture.value;
        activeCardIndex.value = -1;
        activeCardId.value = "";
        activeSectionGesture.value = null;
        const draft = draftSection.value;
        draftSection.value = EMPTY_DRAFT_SECTION;
        if (touchSequenceHadMultiplePointers.value || (sectionGesture && success === false)) {
          if (sectionGesture?.action === "move") {
            applySectionMove({ ...sectionGesture, dx: 0, dy: 0 });
          } else if (sectionGesture && "index" in sectionGesture) {
            const restoredSections = sectionRects.value.slice();
            restoredSections[sectionGesture.index] = sectionGesture.start;
            sectionRects.value = restoredSections;
          }
          return;
        }
        if (index >= 0 && cardId) {
          runOnJS(commitCardPosition)(cardId, x, y);
        } else if (sectionGesture?.action === "create") {
          runOnJS(commitNewSection)(draft);
        } else if (sectionGesture?.action === "move") {
          runOnJS(commitSectionMove)(sectionGesture);
        } else if (sectionGesture && "current" in sectionGesture) {
          runOnJS(commitSectionResize)(sectionGesture.current);
        }
      });

    const targetAtPoint = (screenX: number, screenY: number) => {
      "worklet";
      const x = (screenX - boardX.value) / scale.value;
      const y = (screenY - boardY.value) / scale.value;
      for (let index = cardIds.length - 1; index >= 0; index -= 1) {
        if (pointIsInsideCard(positions.value[index], cardWidth, cardHeights[index], x, y)) {
          return { kind: "card" as const, index };
        }
      }
      const index = sectionIndexAtPoint(sectionRects.value, x, y);
      return index < 0 ? null : { kind: "section" as const, index };
    };

    const tap = Gesture.Tap()
      .maxDistance(8)
      .onEnd((event, success) => {
        if (!success || touchSequenceHadMultiplePointers.value) return;
        if (toolMode.value === "section") return;
        const target = targetAtPoint(event.x, event.y);
        if (target?.kind === "card") {
          runOnJS(handleCardTap)(target.index);
        } else if (target?.kind === "section") {
          runOnJS(handleSectionTap)(target.index);
        } else {
          runOnJS(handleSectionTap)(-1);
          runOnJS(handleCardTap)(-1);
        }
      });

    // 両方のタップが空白で始まる場合だけ認識する。single tapを待たせず、カード操作を保つ。
    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .maxDistance(8)
      .onTouchesDown((event, manager) => {
        const touch = event.allTouches[0];
        if (
          event.numberOfTouches !== 1 || !touch || toolMode.value === "section"
          || targetAtPoint(touch.x, touch.y)
        ) manager.fail();
      })
      .onEnd((event, success) => {
        if (!success || touchSequenceHadMultiplePointers.value || toolMode.value === "section") return;
        releaseGestureFrameLoop();
        stopCameraMotion();
        const targets = doubleTapZoomTargets.value ?? (scale.value > MIN_SCALE
          ? { nextScale: Math.max(MIN_SCALE, scale.value / 2), alternateScale: Math.min(MAX_SCALE, scale.value * 2) }
          : { nextScale: Math.min(MAX_SCALE, scale.value * 2), alternateScale: scale.value });
        const nextScale = targets.nextScale;
        doubleTapZoomTargets.value = { nextScale: targets.alternateScale, alternateScale: nextScale };
        const x = (event.x - boardX.value) / scale.value;
        const y = (event.y - boardY.value) / scale.value;
        animateViewport(event.x - x * nextScale, event.y - y * nextScale, nextScale, VIEWPORT_ANIMATION);
      });

    // 長押しの移動許容内ではpanがactiveにならないため、選択状態に関係なく
    // コンテキストメニューを開ける。閾値を越えた場合だけpanがdragを所有する。
    const longPress = Gesture.LongPress()
      .minDuration(500)
      .onStart((event) => {
        if (touchSequenceHadMultiplePointers.value || toolMode.value === "section") return;
        const target = targetAtPoint(event.x, event.y);
        if (target?.kind === "card") {
          runOnJS(openCardContextMenu)(target.index);
        } else if (target?.kind === "section") {
          runOnJS(openSectionContextMenu)(target.index);
        }
      });

    const pinch = Gesture.Pinch()
      .onBegin(() => {
        // macOSのホイールズーム(1ポインタ)はPanのタッチイベントを発生させないため、
        // ここでも慣性を止める(タッチ端末ではonTouchesDown済みで冪等)。
        stopCameraMotion();
        runOnJS(markViewportInteraction)();
        touchSequenceHadMultiplePointers.value = true;
      })
      .onStart((event) => {
        // 直前のパンの未反映目標値を適用してから、現在のカメラ値を基準にする。
        flushGestureTargets();
        doubleTapZoomTargets.value = null;
        gestureStartScale.value = scale.value;
        pinchBoardX.value = (event.focalX - boardX.value) / scale.value;
        pinchBoardY.value = (event.focalY - boardY.value) / scale.value;
        pinchMomentum.value = {
          ...EMPTY_PINCH_MOMENTUM,
          focalX: event.focalX,
          focalY: event.focalY,
          scale: scale.value,
          at: Date.now(),
        };
      })
      .onUpdate((event) => {
        const shouldAnimateZoom = Platform.OS === "macos" && event.numberOfPointers === 1;
        if (event.numberOfPointers < 2 && !shouldAnimateZoom) return;
        const nextScale = Math.max(
          MIN_SCALE,
          Math.min(MAX_SCALE, gestureStartScale.value * event.scale)
        );
        const nextBoardX = event.focalX - pinchBoardX.value * nextScale;
        const nextBoardY = event.focalY - pinchBoardY.value * nextScale;
        if (!shouldAnimateZoom) {
          // 全指が離れた時の慣性用に、focal移動とscale変化の速度を計測しておく。
          // 1フレームの生値はブレるため、直前の速度と50%ずつ混ぜて滑らかにする。
          // あわせて連続サンプル列内の累積移動量を記録する(離し際スパイクの判別用)。
          const previous = pinchMomentum.value;
          const now = Date.now();
          const dtSeconds = (now - previous.at) / 1000;
          if (dtSeconds > 0) {
            const stepX = event.focalX - previous.focalX;
            const stepY = event.focalY - previous.focalY;
            const scaleStep = nextScale - previous.scale;
            const stepDistance = Math.sqrt(stepX * stepX + stepY * stepY);
            if (stepDistance / dtSeconds > PINCH_FOCAL_JUMP_SPEED) {
              // 指では出せない速度のfocal移動=座標系のジャンプ。速度・累積量には
              // 採用せず、次のサンプルの基準だけを更新する。
              pinchMomentum.value = {
                ...EMPTY_PINCH_MOMENTUM,
                focalX: event.focalX,
                focalY: event.focalY,
                scale: nextScale,
                at: now,
              };
            } else {
              // 前サンプルから64ms超のギャップ=指が止まっていた。速度も累積量も
              // 引き継がず、この瞬間からの動きとして数え直す。
              const gap = dtSeconds > 0.064;
              const blend = gap ? 1 : 0.5;
              const mix = (previousVelocity: number, nextVelocity: number) =>
                previousVelocity + (nextVelocity - previousVelocity) * blend;
              pinchMomentum.value = {
                focalX: event.focalX,
                focalY: event.focalY,
                scale: nextScale,
                velocityX: mix(previous.velocityX, stepX / dtSeconds),
                velocityY: mix(previous.velocityY, stepY / dtSeconds),
                scaleVelocity: mix(previous.scaleVelocity, scaleStep / dtSeconds),
                focalDistance: (gap ? 0 : previous.focalDistance) + stepDistance,
                scaleDistance: (gap ? 0 : previous.scaleDistance) + Math.abs(scaleStep),
                at: now,
              };
            }
          }
          cameraTargetScale.value = nextScale;
          cameraTargetX.value = nextBoardX;
          cameraTargetY.value = nextBoardY;
          cameraTargetDirty.value = true;
          requestGestureFrameLoop();
          return;
        }
        animateViewport(nextBoardX, nextBoardY, nextScale, WHEEL_ZOOM_ANIMATION);
      })
      .onFinalize(() => {
        // パンより先にピンチだけが終わる系列(3本指等)でもループを止め、常駐を防ぐ。
        // multiポインタ系列中はパンがカメラを動かさないため、2本→1本でここが先に
        // 呼ばれても実害はない(ピンチが続けばonUpdateの再要求で自己回復する)。
        releaseGestureFrameLoop();
      });

    return Gesture.Simultaneous(drag, pinch, tap, doubleTap, longPress);
  }, [
    activeCardIndex,
    activeCardId,
    activeCardX,
    activeCardY,
    activeSectionGesture,
    animateViewport,
    boardX,
    boardY,
    cardWidth,
    commitCardPosition,
    commitNewSection,
    commitSectionMove,
    commitSectionResize,
    draftSection,
    doubleTapZoomTargets,
    gestureStartScale,
    gestureStartX,
    gestureStartY,
    cameraTargetDirty,
    cameraTargetScale,
    cameraTargetX,
    cameraTargetY,
    cameraInertiaCount,
    cardDragDirty,
    cardHeights,
    cardIds,
    flushGestureTargets,
    releaseGestureFrameLoop,
    requestGestureFrameLoop,
    handleCardTap,
    handleSectionTap,
    markViewportInteraction,
    openCardContextMenu,
    openSectionContextMenu,
    pinchBoardX,
    pinchBoardY,
    pinchMomentum,
    persistViewport,
    positions,
    remainingTouchTracked,
    remainingTouchStartX,
    remainingTouchStartY,
    scale,
    startCameraInertia,
    stopCameraMotion,
    selectedCardIndex,
    selectedSectionIndex,
    sectionRects,
    panStartScreenX,
    panStartScreenY,
    touchSequenceHadMultiplePointers,
    toolMode,
  ]);

  // カード位置には触らず、パン・ズームだけを初期化する(整頓ボタンとの差別化)。
  const resetViewport = () => {
    stopCameraMotion();
    doubleTapZoomTargets.value = null;
    boardX.value = 0;
    boardY.value = 0;
    scale.value = 1;
    persistViewport(0, 0, 1);
    selectedCardIndex.value = -1;
    selectedSectionIndex.value = -1;
    setSelectedCardId("");
    setSelectedSectionId("");
  };

  // グリッド線46本を1つのPathへまとめ、Skiaの描画ノード数を減らす。
  const gridPath = useMemo(() => {
    const path = Skia.Path.Make();
    for (let x = 0; x <= 900; x += 40) {
      path.moveTo(x, 0);
      path.lineTo(x, 900);
    }
    for (let y = 0; y <= 900; y += 40) {
      path.moveTo(0, y);
      path.lineTo(900, y);
    }
    return path;
  }, []);
  const editingSection = sections.find((section) => section.id === editingSectionId) || null;

  const boardMenuPanelContent = (
    <>
      <TouchableOpacity
        style={screenStyles.menuAction}
        onPress={() => {
          setBoardMenuOpen(false);
          Alert.alert("カードを整頓", "すべてのカードをグリッドに整頓しますか?", [
            { text: "キャンセル", style: "cancel" },
            { text: "整頓", onPress: tidyBoard },
          ]);
        }}
        accessibilityRole="button"
        accessibilityLabel="カードをグリッドに整頓"
      >
        <Ionicons name="grid-outline" size={17} color={theme.colors.iconSecondary} />
        <Text style={screenStyles.menuActionText}>Tidy</Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={screenStyles.menuAction}
        onPress={() => {
          setBoardMenuOpen(false);
          resetViewport();
        }}
        accessibilityRole="button"
        accessibilityLabel="表示位置とズームをリセット"
      >
        <Ionicons name="locate-outline" size={17} color={theme.colors.iconSecondary} />
        <Text style={screenStyles.menuActionText}>Reset</Text>
      </TouchableOpacity>
      <View style={screenStyles.menuDivider} />
      <View style={screenStyles.fontScaleRow}>
        <Text style={screenStyles.menuActionText}>Card text</Text>
        <TouchableOpacity
          style={screenStyles.fontScaleButton}
          onPress={() => setBoardCardTextScale(cardTextScale - SKIA_BOARD_TEXT_SCALE_STEP)}
          disabled={cardTextScale <= SKIA_BOARD_MIN_TEXT_SCALE}
          accessibilityRole="button"
          accessibilityLabel="カード文字を小さくする"
        >
          <Ionicons
            name="remove"
            size={17}
            color={cardTextScale <= SKIA_BOARD_MIN_TEXT_SCALE ? theme.colors.iconMuted : theme.colors.iconSecondary}
          />
        </TouchableOpacity>
        <Text style={screenStyles.fontScaleValue}>{Math.round(cardTextScale * 100)}%</Text>
        <TouchableOpacity
          style={screenStyles.fontScaleButton}
          onPress={() => setBoardCardTextScale(cardTextScale + SKIA_BOARD_TEXT_SCALE_STEP)}
          disabled={cardTextScale >= SKIA_BOARD_MAX_TEXT_SCALE}
          accessibilityRole="button"
          accessibilityLabel="カード文字を大きくする"
        >
          <Ionicons
            name="add"
            size={17}
            color={cardTextScale >= SKIA_BOARD_MAX_TEXT_SCALE ? theme.colors.iconMuted : theme.colors.iconSecondary}
          />
        </TouchableOpacity>
      </View>
    </>
  );
  const boardMenu = (
    <View style={screenStyles.menuBackdrop}>
      <Pressable
        accessibilityLabel="ボードメニューを閉じる"
        onPress={() => setBoardMenuOpen(false)}
        style={StyleSheet.absoluteFill}
      />
      <SafeAreaView pointerEvents="box-none" style={screenStyles.menuSafeArea}>
        <View style={screenStyles.menuPanel}>
          {boardMenuPanelContent}
        </View>
      </SafeAreaView>
    </View>
  );

  return (
    <View style={screenStyles.screen}>
      <GestureDetector gesture={gestures}>
        <View
          ref={canvasHostRef}
          collapsable={false}
          testID="skia-board-canvas-host"
          style={screenStyles.canvasHost}
          onLayout={(event) => {
            const { width, height } = event.nativeEvent.layout;
            setViewport({ width, height });
          }}
        >
          <Canvas style={StyleSheet.absoluteFill}>
            <Group transform={boardTranslate}>
              <Group transform={boardScale}>
                <Path
                  path={gridPath}
                  color={theme.board.grid}
                  style="stroke"
                  strokeWidth={theme.borders.thin}
                />
                {sections.map((section, index) => (
                  <SkiaBoardSectionRegion
                    key={section.id}
                    index={index}
                    sections={sectionRects}
                    section={section}
                    initialRect={renderedSectionRects[index]}
                    theme={theme}
                    selected={section.id === selectedSectionId}
                  />
                ))}
                {!!links?.length && (
                  <SkiaBoardSessionLinks
                    links={links}
                    cardIds={cardIds}
                    positions={positions}
                    cardWidth={cardWidth}
                    theme={theme}
                  />
                )}
                <SkiaBoardSectionDraft
                  draft={draftSection}
                  color={DEFAULT_SECTION_COLOR}
                  theme={theme}
                />
              </Group>
            </Group>
            {sections.map((section, index) => (
              <SkiaBoardSectionOverlay
                key={section.id}
                index={index}
                sections={sectionRects}
                initialRect={renderedSectionRects[index]}
                selected={section.id === selectedSectionId}
                boardX={boardX}
                boardY={boardY}
                scale={scale}
                labelParagraph={sectionLabelParagraphs[index]}
                theme={theme}
              />
            ))}
            <Group transform={boardTranslate}>
              <Group transform={boardScale}>
                {items.map((item, index) => (
                  <BoardCard
                    key={item.cardId}
                    cardWidth={cardWidth}
                    index={index}
                    positions={positions}
                    item={item}
                    theme={theme}
                    selected={item.cardId === selectedCardId}
                    selectionOpacity={selectionOpacity}
                    attentionOpacity={attentionOpacity}
                    titleFontSize={titleFontSize}
                    bodyFontSize={bodyFontSize}
                    runnerUrl={runnerUrl}
                    runnerToken={runnerToken}
                    activityBadges={activityPlacement.cards.get(item.cardId) || EMPTY_ACTIVITY_BADGES}
                  />
                ))}
              </Group>
            </Group>
          </Canvas>
        </View>
      </GestureDetector>

      {activeScreen === "skia_board" && attentionTargets.length > 0 && (
        <SkiaBoardAttentionArrows
          targets={attentionTargets}
          positions={positions}
          boardX={boardX}
          boardY={boardY}
          scale={scale}
          cardWidth={cardWidth}
          viewport={viewport}
          opacity={attentionOpacity}
          theme={theme}
          topInset={screenStyles.header.minHeight}
          bottomInset={screenStyles.footerRow.minHeight + screenStyles.footerRow.marginBottom}
          onPress={focusAttention}
        />
      )}

      <SkiaBoardActivityStatus
        badges={[...activityPlacement.global, ...Array.from(activityPlacement.cards.values()).flat()]}
        theme={theme}
      />

      <SafeAreaView
        pointerEvents="box-none"
        style={screenStyles.headerSafeArea}
        testID="skia-board-header-safe-area"
      >
        <View pointerEvents="box-none" style={screenStyles.header} testID="skia-board-header">
          <TouchableOpacity
            style={screenStyles.headerButton}
            onPress={openDrawer}
            accessibilityRole="button"
            accessibilityLabel={unreadCount > 0 ? `ナビゲーションを開く、未読 ${unreadCount}件` : "ナビゲーションを開く"}
          >
            <SessionSyncIndicator phase={!drawerOpen && activeScreen === "skia_board" ? directorySync.phase : undefined} variant="ring" />
            <Text style={screenStyles.headerButtonText}>☰</Text>
            {unreadCount > 0 || completionFlashing ? (
              <Animated.View
                style={[screenStyles.unreadBadge, unreadCount <= 0 && screenStyles.unreadCompletionDot, { opacity: unreadBadgeOpacity }]}
                testID="skia-board-unread-badge"
                pointerEvents="none"
              >
                {unreadCount > 0 ? <Text style={screenStyles.unreadBadgeText}>{unreadCount > 99 ? "99+" : unreadCount}</Text> : null}
              </Animated.View>
            ) : null}
          </TouchableOpacity>
          <TouchableOpacity
            style={screenStyles.headerButton}
            onPress={() => setBoardMenuOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="ボードメニューを開く"
          >
            <Ionicons name="ellipsis-horizontal" size={22} color={theme.colors.floatingControlText} />
          </TouchableOpacity>
        </View>
      </SafeAreaView>

      <SafeAreaView pointerEvents="box-none" style={screenStyles.toolsSafeArea} testID="skia-board-tools-safe-area">
        <View pointerEvents="box-none" style={screenStyles.footerRow} testID="skia-board-footer-row">
          <View style={screenStyles.tools}>
            <TouchableOpacity
              style={[screenStyles.toolButton, tool === "select" && screenStyles.toolButtonSelected]}
              onPress={() => selectTool("select")}
              accessibilityRole="button"
              accessibilityState={{ selected: tool === "select" }}
              accessibilityLabel="選択と移動"
            >
              <Ionicons
                name="navigate-outline"
                size={21}
                color={tool === "select" ? theme.colors.textOnAccent : theme.colors.iconSecondary}
              />
            </TouchableOpacity>
            <TouchableOpacity
              style={[screenStyles.toolButton, tool === "section" && screenStyles.toolButtonSelected]}
              onPress={() => selectTool("section")}
              accessibilityRole="button"
              accessibilityState={{ selected: tool === "section" }}
              accessibilityLabel="セクションを作成"
            >
              <Ionicons
                name="scan-outline"
                size={22}
                color={tool === "section" ? theme.colors.textOnAccent : theme.colors.iconSecondary}
              />
            </TouchableOpacity>
            {voicePlayback ? (
              <TouchableOpacity
                testID="skia-board-voice-conversation"
                style={screenStyles.toolButton}
                onPress={() => { setVoiceControlSignal(undefined); setVoiceTargetId(""); setVoiceOpenSequence((current) => current + 1); setConsultationOpen(false); setVoiceOpen(true); }}
                accessibilityRole="button"
                accessibilityLabel="音声会話"
              >
                <Ionicons name="mic-outline" size={23} color={theme.colors.iconSecondary} />
                {voiceUnreadCount > 0 ? <View testID="skia-board-voice-unread"
                  style={{ position: "absolute", top: 0, right: 0, minWidth: 16, height: 16,
                    borderRadius: 8, paddingHorizontal: 3, alignItems: "center", justifyContent: "center",
                    backgroundColor: theme.colors.accent }}>
                  <Text style={{ color: theme.colors.textOnAccent, fontSize: 10, fontWeight: "700" }}>
                    {voiceUnreadCount > 99 ? "99+" : voiceUnreadCount}
                  </Text>
                </View> : null}
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity testID="skia-board-consultation" style={screenStyles.toolButton}
              accessibilityRole="button" accessibilityLabel="相談" onPress={() => { setVoiceOpen(false); setConsultationOpen(true); }}>
              <Ionicons name="people-outline" size={23} color={theme.colors.iconSecondary} />
            </TouchableOpacity>
          </View>
          <View pointerEvents="box-none" style={screenStyles.usageSafeArea} testID="skia-board-usage-safe-area">
            <View style={screenStyles.usagePill} testID="skia-board-usage-pill">
              <RunningSessionCount />
              <CodexStatusSummaryMenu compact />
            </View>
          </View>
        </View>
      </SafeAreaView>
      {voiceOpen && voicePlayback ? (
        <VoiceConversationScreen key={voiceOpenSequence} {...voicePlayback} initialOrchestratorId={voiceTargetId} initialControlSignal={voiceControlSignal}
          onClose={() => setVoiceOpen(false)} />
      ) : null}
      {consultationOpen ? <VoiceConsultationScreen playback={voicePlayback} onClose={() => setConsultationOpen(false)} /> : null}
      <SessionContextMenu
        target={sessionContextMenuTarget}
        onClose={() => setSessionContextMenuTarget(null)}
      />
      <AppModal visible={boardMenuOpen} transparent animationType="fade" onRequestClose={() => setBoardMenuOpen(false)}>
        {boardMenu}
      </AppModal>
      <SkiaBoardSectionEditor
        section={editingSection}
        onClose={() => setEditingSectionId("")}
        onSave={(update) => {
          if (editingSectionId) updateBoardSection(editingSectionId, update);
          setEditingSectionId("");
        }}
        onDelete={() => {
          if (editingSection) confirmRemoveSection(editingSection);
        }}
      />
      <SkiaBoardCardAppearanceEditor
        target={appearanceTarget}
        directories={registeredDirectories}
        runnerUrl={runnerUrl}
        runnerToken={runnerToken}
        onClose={() => setAppearanceTarget(null)}
        onSave={(appearance) => {
          if (appearanceTarget) updateBoardCardAppearance(appearanceTarget.cardId, appearance);
          setAppearanceTarget(null);
        }}
      />
      <RunnerMediaViewer
        media={runnerMedia}
        onRequestClose={() => setRunnerMedia(null)}
      />
      <RunnerFileViewer
        target={runnerFileViewerTarget}
        runnerUrl={runnerUrl}
        runnerToken={runnerToken}
        onRequestClose={() => setRunnerFileViewerTarget(null)}
        onAutoSave={autoSaveFileContent}
      />
      <WorkspaceFileRenameDialog
        target={renameTarget}
        onCancel={cancelRename}
        onRename={renameFile}
      />
      <WorkspaceTextFileEditor
        target={editTarget}
        runnerUrl={runnerUrl}
        runnerToken={runnerToken}
        rootDirectory={fileMenuRootDir}
        onClose={cancelEdit}
        onSave={writeFileContent}
      />
    </View>
  );
}

function createScreenStyles(theme: VisualTheme) {
  return StyleSheet.create({
    screen: {
      flex: 1,
      backgroundColor: theme.board.canvas,
    },
    headerSafeArea: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
    },
    header: {
      minHeight: 54,
      paddingHorizontal: 12,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    headerButton: {
      width: 44,
      height: 44,
      borderRadius: 22,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.colors.floatingControlSurface,
    },
    unreadBadge: {
      position: "absolute",
      top: -3,
      right: -5,
      minWidth: 21,
      height: 21,
      paddingHorizontal: 5,
      borderRadius: 11,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.colors.primaryAction,
      borderWidth: 2,
      borderColor: theme.colors.floatingControlSurface,
    },
    unreadCompletionDot: {
      minWidth: 10,
      height: 10,
      paddingHorizontal: 0,
      borderRadius: 5,
    },
    unreadBadgeText: {
      color: theme.colors.textOnAccent,
      fontSize: 11,
      lineHeight: 15,
      fontWeight: "800",
    },
    headerButtonText: {
      color: theme.colors.floatingControlText,
      fontSize: theme.typography.sectionTitle.fontSize,
      lineHeight: theme.typography.sectionTitle.lineHeight,
      fontWeight: "700",
    },
    canvasHost: {
      flex: 1,
      overflow: "hidden",
    },
    toolsSafeArea: {
      position: "absolute",
      left: 0,
      right: 0,
      bottom: 0,
      alignItems: "center",
    },
    footerRow: {
      alignSelf: "stretch",
      minHeight: 54,
      marginBottom: 12,
      alignItems: "center",
      justifyContent: "center",
    },
    tools: {
      padding: 5,
      borderRadius: 14,
      flexDirection: "row",
      gap: 4,
      backgroundColor: theme.colors.floatingSurface,
      shadowColor: theme.colors.shadow,
      shadowOpacity: 0.16,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
    },
    toolButton: {
      width: 44,
      height: 44,
      borderRadius: 10,
      alignItems: "center",
      justifyContent: "center",
    },
    toolButtonSelected: {
      backgroundColor: theme.colors.accent,
    },
    usageSafeArea: {
      position: "absolute",
      right: 14,
      top: 0,
      bottom: 0,
      justifyContent: "center",
    },
    usagePill: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 16,
      backgroundColor: theme.colors.floatingSurface,
    },
    menuBackdrop: {
      flex: 1,
      backgroundColor: "transparent",
    },
    menuSafeArea: {
      flex: 1,
      alignItems: "flex-end",
      paddingHorizontal: 12,
      paddingTop: 6,
    },
    menuPanel: {
      width: 220,
      padding: 8,
      borderRadius: 12,
      borderWidth: theme.borders.thin,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface,
      shadowColor: theme.colors.shadow,
      shadowOpacity: 0.16,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 5 },
      elevation: 8,
    },
    menuAction: {
      minHeight: 44,
      paddingHorizontal: 8,
      flexDirection: "row",
      alignItems: "center",
      gap: 9,
    },
    menuActionText: {
      color: theme.colors.textSecondary,
      fontSize: theme.typography.compact.fontSize,
      lineHeight: theme.typography.compact.lineHeight,
      fontWeight: "700",
    },
    menuDivider: {
      height: theme.borders.thin,
      marginVertical: 5,
      backgroundColor: theme.colors.borderSubtle,
    },
    fontScaleRow: {
      minHeight: 44,
      paddingLeft: 8,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
    },
    fontScaleButton: {
      width: 44,
      height: 44,
      borderRadius: 8,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.colors.surfaceMuted,
    },
    fontScaleValue: {
      minWidth: 35,
      color: theme.colors.textMuted,
      fontSize: theme.typography.caption.fontSize,
      lineHeight: theme.typography.caption.lineHeight,
      textAlign: "center",
    },
  });
}

const screenStylesByTheme = createStylesByTheme(createScreenStyles);

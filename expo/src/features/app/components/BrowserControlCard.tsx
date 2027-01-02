import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { ActivityIndicator, Animated, Image, Platform, SafeAreaView, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View, type ViewProps } from "react-native";
import { requireNativeViewManager, requireOptionalNativeModule } from "expo-modules-core";
import { Gesture, GestureDetector, GestureHandlerRootView, type TouchData } from "react-native-gesture-handler";
import Svg, { Path } from "react-native-svg";
import { KeyboardAvoidingView } from "../keyboardController";
import { AppModal } from "./AppModal";
import type { BrowserControlFocus, BrowserControlFrame, BrowserControlInput, BrowserControlRequest } from "../hooks/useBrowserControl";
import { BrowserControlContext } from "../contexts/BrowserControlContext";
import { useReduceMotionEnabled } from "../hooks/useReduceMotionEnabled";
import { useVisualTheme } from "../theme/VisualThemeContext";
import { USE_NATIVE_ANIMATION_DRIVER } from "../utils/animationDriver";
import { formatMessageTimestampLabel } from "../utils/formatting";

const statusText = { starting: "Macに接続中…", completed: "Macの操作を終了しました", cancelled: "キャンセルしました",
  expired: "接続が終了しました", invalidated: "操作対象の画面が変わりました",
  failed: "画面を取得できませんでした。もう一度Macの操作を依頼してください。",
  control_status_unknown: "画面を確認できないため操作を停止しました。操作結果はMacで確認してください。" };
const desktopFailureText = {
  desktop_relock_unconfirmed: "Macの再ロックを確認できませんでした。Macの状態を確認してください。",
  desktop_pin_unavailable: "MacのPIN欄を確認できないため、PINを送信せずに中止しました。",
  desktop_app_not_installed: "MacにBitty Desktop Controlをインストールしてください。",
  desktop_display_unavailable: "Macの画面を利用できません。ロックを解除し、画面を点灯してから、もう一度操作を依頼してください。",
  desktop_app_update_required: "MacのBitty Desktop Controlを更新してください。",
  desktop_app_invalid: "MacのBitty Desktop Controlの署名を確認して、再インストールしてください。",
  desktop_permission_required: "Macのシステム設定でBitty Desktop Controlの画面収録とアクセシビリティを許可してください。",
  desktop_control_unavailable: "Macに接続できませんでした。Bitty Desktop Controlを確認してください。",
  desktop_control_busy: "別の接続で操作中です。現在の操作を終了してから接続してください。",
};

type KeyboardInput = { focusRevision: string; text?: string; key?: "Backspace" | "Enter" };
type ViewZoom = { scale: number; x: number; y: number };
type Cursor = { x: number; y: number };
type BrowserPoint = { localX: number; localY: number; touches: number; distance: number; inside: boolean };
type BrowserGesture = BrowserPoint & { moved: boolean; twoFinger: boolean; dragArmed: boolean; dragging: boolean; mode: "pending" | "scroll" | "pinch";
  startX: number; startY: number; startDistance: number; startZoom: ViewZoom };
function browserViewGeometry(width: number, height: number, aspectRatio: number) {
  const viewportHeight = height || width / aspectRatio;
  const fittedWidth = Math.min(width, viewportHeight * aspectRatio), fittedHeight = fittedWidth / aspectRatio;
  return { width, height: viewportHeight, fittedWidth, fittedHeight, fittedX: (width - fittedWidth) / 2, fittedY: (viewportHeight - fittedHeight) / 2 };
}
function clampViewZoom(g: ReturnType<typeof browserViewGeometry>, scale: number, left: number, top: number): ViewZoom {
  const width = g.fittedWidth * scale, height = g.fittedHeight * scale;
  return { scale,
    x: (width <= g.width ? (g.width - width) / 2 : Math.max(g.width - width, Math.min(0, left))) - g.fittedX,
    y: (height <= g.height ? (g.height - height) / 2 : Math.max(g.height - height, Math.min(0, top))) - g.fittedY };
}
const NativeKeyboard = Platform.OS === "ios" && requireOptionalNativeModule("BittyBrowserKeyboard")
  ? requireNativeViewManager<ViewProps & { focusRevision: string | null; keyboardOpen: boolean; kind: string; foregroundColor: string; onInput: (event: { nativeEvent: KeyboardInput }) => void }>("BittyBrowserKeyboard") : null;

const NativePIN = NativeKeyboard
  ? requireNativeViewManager<ViewProps & { pinKey: string; onSealed: (event: { nativeEvent: { sealed: string } }) => void }>("BittyBrowserKeyboard", "CardPINView") : null;

type CardProps = { request: BrowserControlRequest; initiallyOpened?: boolean };

export function BrowserControlCard(props: CardProps) {
  return props.request.developmentUnlock ? <UnlockCard {...props} /> : <ManualCard {...props} />;
}

function UnlockCard({ request, initiallyOpened }: CardProps) {
  const controller = useContext(BrowserControlContext);
  const { theme } = useVisualTheme();
  const { width, height } = useWindowDimensions();
  const { requestId, status, pinKey, pinSent, failureCode } = request;
  useEffect(() => {
    if (!request.developmentUnlock || !initiallyOpened || !controller) return;
    const stop = controller.watch(requestId, () => {});
    if (!stop) return;
    void controller.command(requestId, "start");
    return stop;
  }, [request.developmentUnlock, initiallyOpened, controller?.watch, controller?.command, requestId]);
  const text = { color: theme.colors.textPrimary };
  if (!controller) return null;
  if (!initiallyOpened || !["pending", "starting", "active"].includes(status)) {
    return <View style={[styles.card, { borderColor: theme.colors.borderStrong }]}>
      <Text style={text}>{status === "completed" ? "Macのロックを解除しました。" :
        pinSent ? "解除を確認できませんでした。Macに未確定の入力が残っている可能性があります。PINは再送しません。" :
        failureCode === "desktop_permission_required" ? "MacのBitty Desktop Controlにアクセシビリティの許可が必要です。" :
        failureCode ? desktopFailureText[failureCode] : "PINを送信せずに中止しました。"}</Text>
    </View>;
  }
  const cancel = () => { void controller.command(requestId, "cancel"); };
  return <AppModal visible presentationStyle="fullScreen" animationType="none" onRequestClose={cancel} testID="desktop-unlock">
    <SafeAreaView style={[styles.fullscreenRoot, { backgroundColor: theme.colors.surface }]} accessibilityViewIsModal>
      <View style={[styles.fullscreenBody, { alignItems: "center", justifyContent: "center" }, width > height && { flexDirection: "row" }]}>
        <View style={{ alignItems: "center", gap: 14, flexShrink: 1 }}>
          <Text style={[text, { fontSize: 21, fontWeight: "700" }]}>Macのロック解除</Text>
          {!request.developmentUnlock && <Text style={text}>解除後は手元のMacにも画面が表示されます。</Text>}
          <Text style={text}>{!NativePIN ? "対応するiPhone版のBittyが必要です。" :
            pinSent ? "Macの解除を確認中…" : pinKey ? "スマートカードのPIN（6〜16桁）" : "MacのPIN欄を確認中…"}</Text>
          <TouchableOpacity accessibilityRole="button" style={styles.button} onPress={cancel}>
            <Text style={{ color: theme.colors.controlAccent }}>中止</Text>
          </TouchableOpacity>
        </View>
        {NativePIN && pinKey && status === "active" &&
          <NativePIN testID="desktop-pin" style={{ flex: 1, height: "100%", maxHeight: 430, width: "100%", maxWidth: 400 }}
            pinKey={pinKey} onSealed={({ nativeEvent }) => { void controller.command(requestId, "submitPIN", nativeEvent.sealed); }} />}
      </View>
    </SafeAreaView>
  </AppModal>;
}

function ManualCard({ request, initiallyOpened = false }: CardProps) {
  const controller = useContext(BrowserControlContext);
  const { theme } = useVisualTheme();
  const [opened, setOpened] = useState(initiallyOpened);
  const [fullscreen, setFullscreen] = useState(false);
  const [frame, setFrame] = useState<BrowserControlFrame | null>(null);
  const imageSource = useMemo(() => frame && { uri: `data:image/jpeg;base64,${frame.data}` }, [frame]);
  const [hasDisplay, setHasDisplay] = useState(false);
  const [focus, setFocus] = useState<BrowserControlFocus | null>(null);
  const latestFocus = useRef<BrowserControlFocus | null>(null);
  const [desktopKeyboardOpen, setDesktopKeyboardOpen] = useState(false);
  const keyboardGeneration = useRef(0);
  const closeDesktopKeyboard = useCallback(() => { keyboardGeneration.current++; setDesktopKeyboardOpen(false); }, []);
  const updateFocus = useCallback((next: BrowserControlFocus | null) => {
    if (!next || next.focusRevision !== latestFocus.current?.focusRevision) closeDesktopKeyboard();
    latestFocus.current = next; setFocus(next);
  }, [closeDesktopKeyboard]);
  const [cursor, setCursor] = useState<Cursor>({ x: 0.5, y: 0.5 });
  const [ripple, setRipple] = useState<(Cursor & { opacity: Animated.Value }) | null>(null);
  const reduceMotion = useReduceMotionEnabled();
  const rippleScale = useMemo(() => ripple && reduceMotion === false
    ? ripple.opacity.interpolate({ inputRange: [0, 1], outputRange: [1.3, 0.45] }) : 1, [ripple, reduceMotion]);
  const cursorRef = useRef(cursor);
  const updateCursor = useCallback((next: Cursor) => { cursorRef.current = next; setCursor(next); }, []);
  const displayed = useRef<BrowserControlFrame | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<ViewZoom>({ scale: 1, x: 0, y: 0 });
  const zoomRef = useRef(zoom);
  const updateZoom = useCallback((next: ViewZoom) => { zoomRef.current = next; setZoom(next); }, []);
  const latestFrame = useRef<BrowserControlFrame | null>(null);
  const queuedFrame = useRef<BrowserControlFrame | null>(null);
  const imageEpoch = useRef(0);
  const previousStatus = useRef(request.status);
  const previousViewState = useRef(request.viewState);
  const canTap = useRef(false);
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null);
  const gesture = useRef<BrowserGesture | null>(null);
  const clear = useCallback(() => { imageEpoch.current++; latestFrame.current = queuedFrame.current = null; setFrame(null); setHasDisplay(false); displayed.current = null; updateFocus(null); gesture.current = null; canTap.current = false; lastTap.current = null; updateCursor({ x: 0.5, y: 0.5 }); updateZoom({ scale: 1, x: 0, y: 0 }); }, [updateCursor, updateZoom, updateFocus]);
  const invalidate = useCallback(() => {
    // Restore the last decoded source if a replacement image was still loading.
    if (latestFrame.current && latestFrame.current !== displayed.current) {
      imageEpoch.current++; setFrame(displayed.current); displayed.current = null;
    }
    latestFrame.current = queuedFrame.current = null; setHasDisplay(false); updateFocus(null);
    gesture.current = null; canTap.current = false; lastTap.current = null;
  }, [updateFocus]);
  useEffect(() => {
    if (!opened || !controller) return;
    const stop = controller.watch(request.requestId, (next) => {
      if (!next) { clear(); return; }
      const shown = displayed.current, loading = latestFrame.current;
      // Changing the Image source mid-decode can cancel every load on a slow phone.
      if (loading && loading !== shown && loading.width === next.width && loading.height === next.height && loading.data !== next.data) {
        queuedFrame.current = next;
        return;
      }
      queuedFrame.current = null;
      // Native Image does not load an unchanged URI again. Already displayed pixels need no new decode.
      if (shown && shown.data === next.data && shown.width === next.width && shown.height === next.height) {
        latestFrame.current = next; displayed.current = next; setHasDisplay(true);
        controller.ack(request.requestId, next.frameId); return;
      }
      if (shown && (shown.width !== next.width || shown.height !== next.height)) {
        closeDesktopKeyboard();
        displayed.current = null; setHasDisplay(false); gesture.current = null; canTap.current = false;
        lastTap.current = null; updateCursor({ x: 0.5, y: 0.5 });
        updateZoom({ scale: 1, x: 0, y: 0 });
      }
      latestFrame.current = next; setFrame(next);
    }, updateFocus, invalidate);
    if (!stop) { clear(); setOpened(false); setFullscreen(false); return; }
    void controller.command(request.requestId, "startRemote");
    return stop;
  }, [clear, controller?.command, controller?.watch, opened, request.requestId, updateCursor, updateFocus, updateZoom, invalidate, closeDesktopKeyboard]);
  useEffect(() => {
    const paused = request.status === "pending" && !request.viewState && (["starting", "active"].includes(previousStatus.current) || !!previousViewState.current);
    previousStatus.current = request.status; previousViewState.current = request.viewState;
    if (paused || !["pending", "starting", "active"].includes(request.status)) { clear(); setOpened(false); setFullscreen(false); }
  }, [clear, request.status, request.viewState]);
  const send = (input: BrowserControlInput) => {
    const drawn = displayed.current;
    if (request.status !== "active" || request.viewState || !hasDisplay || !drawn || !controller) {
      if (input.type === "contextmenu") controller?.diagnose?.(request.requestId, "contextmenu_rejected", { reason: request.status !== "active" ? "inactive" : request.viewState ? "loading" : !hasDisplay || !drawn ? "no_display" : "no_controller" });
      return;
    }
    if (input.type === "down" || input.type === "contextmenu") closeDesktopKeyboard();
    if (input.type === "contextmenu") controller?.diagnose?.(request.requestId, "contextmenu_requested");
    return controller.input(request.requestId, input, drawn.frameId);
  };
  const aspectRatio = frame ? frame.width / frame.height : 4 / 3;
  const geometry = browserViewGeometry(viewport.width, viewport.height, aspectRatio);
  const { fittedWidth, fittedHeight, fittedX, fittedY } = geometry;
  const point = (touches: Pick<TouchData, "x" | "y">[]): BrowserPoint | null => {
    const drawn = displayed.current;
    if (!drawn || !fittedWidth || !touches.length) return null;
    const count = touches.length;
    const x = touches.reduce((sum, touch) => sum + touch.x, 0) / count;
    const y = touches.reduce((sum, touch) => sum + touch.y, 0) / count;
    const view = zoomRef.current;
    const remoteX = (x - fittedX - view.x) / (fittedWidth * view.scale);
    const remoteY = (y - fittedY - view.y) / (fittedHeight * view.scale);
    return { localX: x, localY: y, touches: count,
      distance: count >= 2 ? Math.hypot(touches[0].x - touches[1].x, touches[0].y - touches[1].y) : 0,
      inside: remoteX >= 0 && remoteX <= 1 && remoteY >= 0 && remoteY <= 1 };
  };
  const current = useRef({ send, point, status: request.status, geometry, diagnose: controller?.diagnose });
  current.current = { send, point, status: request.status, geometry, diagnose: controller?.diagnose };
  const keepCursorVisible = (g: ReturnType<typeof browserViewGeometry>, view: ViewZoom) => {
    const previous = cursorRef.current;
    const width = g.fittedWidth * view.scale, height = g.fittedHeight * view.scale;
    if (!width || !height) return;
    const left = g.fittedX + view.x, top = g.fittedY + view.y;
    const x = left + previous.x * width, y = top + previous.y * height;
    const marginX = Math.min(24, g.width / 4), marginY = Math.min(24, g.height / 4);
    if (x < 0 || x >= g.width || y < 0 || y >= g.height) {
      updateCursor({ x: Math.max(0, Math.min(1, (Math.max(marginX, Math.min(g.width - marginX, x)) - left) / width)),
        y: Math.max(0, Math.min(1, (Math.max(marginY, Math.min(g.height - marginY, y)) - top) / height)) });
    }
  };
  const beginGesture = (p: BrowserPoint): BrowserGesture => ({ ...p, moved: p.touches >= 2, twoFinger: p.touches >= 2,
    dragArmed: false, dragging: false, mode: "pending", startX: p.localX, startY: p.localY, startDistance: p.distance, startZoom: zoomRef.current });
  const changeTouches = (p: BrowserPoint) => {
    const previous = gesture.current;
    if (!previous) return false;
    if (p.touches >= 2 && !previous.twoFinger) {
      canTap.current = false;
      lastTap.current = null;
      if (previous.dragging) current.current.send({ type: "up", ...cursorRef.current });
      gesture.current = beginGesture(p); return true;
    }
    if (p.touches !== previous.touches) { gesture.current = { ...previous, ...p, startX: p.localX, startY: p.localY, startDistance: p.distance, startZoom: zoomRef.current }; return true; }
    return false;
  };
  const cancelGesture = () => {
    const previous = gesture.current; gesture.current = null; canTap.current = false; lastTap.current = null;
    if (previous?.dragging) send({ type: "up", ...cursorRef.current });
  };
  const switchFullscreen = (next: boolean) => {
    cancelGesture(); imageEpoch.current++; displayed.current = null; setHasDisplay(false);
    if (latestFrame.current) setFrame(latestFrame.current);
    updateZoom({ scale: 1, x: 0, y: 0 }); setViewport({ width: 0, height: 0 }); setFullscreen(next);
  };
  const ready = request.status === "active" && !request.viewState && hasDisplay;
  useEffect(() => {
    if (!ripple) return;
    if (!ready) { setRipple(null); return; }
    const fade = Animated.timing(ripple.opacity, {
      toValue: 0, duration: 340, useNativeDriver: USE_NATIVE_ANIMATION_DRIVER, isInteraction: false,
    });
    fade.start(({ finished }) => {
      if (finished) setRipple((active) => active === ripple ? null : active);
    });
    return () => fade.stop();
  }, [ready, ripple]);
  useEffect(() => { controller?.diagnose?.(request.requestId, "gesture_ready", { ready }); }, [controller?.diagnose, ready, request.requestId]);
  const keyboardRevision = ready && focus?.editable ? `desktop:${keyboardGeneration.current}` : null;
  const touchGesture = useMemo(() => {
    // A native recognizer owns the touch before the enclosing chat ScrollView starts scrolling.
    const pan = Gesture.Pan().enabled(ready).minDistance(0).runOnJS(true).withTestId(`browser-control-pan-${request.requestId}`)
    .onTouchesDown((event) => {
      const p = current.current.point(event.allTouches);
      if (event.numberOfTouches === event.changedTouches.length) current.current.diagnose?.(request.requestId, "gesture_touch_begin", { ready, hasPoint: !!p, inside: !!p?.inside, pointers: event.numberOfTouches });
      if (!p || current.current.status !== "active") return;
      if (gesture.current) { changeTouches(p); return; }
      if (event.numberOfTouches !== event.changedTouches.length) { canTap.current = false; return; }
      if (!p.inside) { canTap.current = false; return; }
      canTap.current = p.touches === 1;
      const tap = lastTap.current; lastTap.current = null;
      const elapsed = tap ? Date.now() - tap.time : Infinity;
      gesture.current = { ...beginGesture(p), dragArmed: p.touches === 1 && !!tap && elapsed >= 0 && elapsed <= 300
        && Math.hypot(p.localX - tap.x, p.localY - tap.y) <= 24 };
    })
    .onTouchesMove((event) => {
      const p = current.current.point(event.allTouches); if (!p || changeTouches(p)) return;
      const previous = gesture.current;
      if (!previous || previous.twoFinger && p.touches !== 2) return;
      const drawn = displayed.current!;
      if (!previous.moved && Math.hypot(p.localX - previous.localX, p.localY - previous.localY) < 5) return;
      if (!previous.moved) current.current.diagnose?.(request.requestId, "pan_motion_started");
      canTap.current = false;
      if (!previous.twoFinger) {
        const g = current.current.geometry, view = zoomRef.current;
        if (previous.dragArmed && !previous.dragging) {
          current.current.send({ type: "down", ...cursorRef.current });
          previous.dragging = true;
        }
        const next = { x: Math.max(0, Math.min(1, cursorRef.current.x + (p.localX - previous.localX) / (g.fittedWidth * view.scale))),
          y: Math.max(0, Math.min(1, cursorRef.current.y + (p.localY - previous.localY) / (g.fittedHeight * view.scale))) };
        updateCursor(next);
        current.current.send({ type: "move", ...next });
        // Pan immediately around the cursor when zoomed, stopping at the page boundaries.
        if (view.scale > 1) updateZoom(clampViewZoom(g, view.scale,
          g.width / 2 - next.x * g.fittedWidth * view.scale,
          g.height / 2 - next.y * g.fittedHeight * view.scale));
      }
      else {
        const translation = Math.hypot(p.localX - previous.startX, p.localY - previous.startY);
        const distanceChange = Math.abs(p.distance - previous.startDistance);
        let mode = previous.mode;
        if (mode === "pending") {
          if (distanceChange >= Math.max(6, previous.startDistance * 0.08) && distanceChange > translation * 0.65) mode = "pinch";
          // A changing finger distance can reach the scroll threshold before the pinch threshold.
          else if (translation >= 5 && distanceChange <= translation * 0.65) mode = "scroll";
          else return;
        }
        if (mode === "pinch") {
          const g = current.current.geometry, initial = previous.startZoom;
          const scale = Math.max(1, Math.min(6, initial.scale * p.distance / Math.max(1, previous.startDistance)));
          const left = p.localX - (previous.startX - g.fittedX - initial.x) / initial.scale * scale;
          const top = p.localY - (previous.startY - g.fittedY - initial.y) / initial.scale * scale;
          const next = clampViewZoom(g, scale, left, top);
          keepCursorVisible(g, next); updateZoom(next);
        } else {
          const g = current.current.geometry, scale = zoomRef.current.scale;
          current.current.send({ type: "scroll", ...cursorRef.current,
            deltaX: Math.max(-2000, Math.min(2000, (previous.localX - p.localX) / (g.fittedWidth * scale) * drawn.width)),
            deltaY: Math.max(-2000, Math.min(2000, (previous.localY - p.localY) / (g.fittedHeight * scale) * drawn.height)) });
        }
        gesture.current = { ...previous, ...p, mode, moved: true }; return;
      }
      gesture.current = { ...previous, ...p, moved: true };
    })
    .onTouchesUp((event) => {
      // iOS allTouches still contains the lifted pointers in an UP event.
      const remaining = event.allTouches.filter((touch) => !event.changedTouches.some((changed) => changed.id === touch.id));
      if (remaining.length) { const p = current.current.point(remaining); if (p) changeTouches(p); return; }
      const previous = gesture.current;
      gesture.current = null;
      if (previous?.dragging) { current.current.send({ type: "up", ...cursorRef.current }); }
    })
    .onFinalize((event) => { const previous = gesture.current;
      current.current.diagnose?.(request.requestId, "pan_finalized", { state: event.state, hadGesture: !!previous });
      gesture.current = null; if (previous?.dragging) current.current.send({ type: "up", ...cursorRef.current }); });
    const click = (button: "left" | "right") => {
      const position = cursorRef.current;
      if (button === "left" && !current.current.send({ type: "down", ...position })) return;
      const queued = current.current.send({ type: button === "left" ? "up" : "contextmenu", ...position });
      if (queued) setRipple({ ...position, opacity: new Animated.Value(1) });
    };
    // A stationary pan can fail before its raw UP arrives; native Tap owns click recognition.
    const tap = Gesture.Tap().enabled(ready).maxDistance(5).runOnJS(true).withTestId(`browser-control-tap-${request.requestId}`)
      .onEnd((event, success) => {
        if (!success || !canTap.current) return;
        canTap.current = false;
        const p = current.current.point([event]); if (!p?.inside) return;
        lastTap.current = { time: Date.now(), x: p.localX, y: p.localY };
        click("left");
      }).onFinalize((_event, success) => { canTap.current = false; if (!success) lastTap.current = null; });
    const longPress = Gesture.LongPress().enabled(ready).minDuration(500).maxDistance(5).numberOfPointers(1)
      .runOnJS(true).withTestId(`browser-control-long-press-${request.requestId}`)
      .onBegin((event) => { current.current.diagnose?.(request.requestId, "long_press_begin", { state: event.state, pointers: event.numberOfPointers }); })
      .onStart((event) => {
        const previous = gesture.current, p = current.current.point([event]);
        const rejection = !p ? "no_point" : !p.inside ? "outside" : !previous ? "no_gesture" : previous.moved ? "moved" : previous.twoFinger ? "multitouch" : previous.dragging ? "dragging" : current.current.status !== "active" ? "inactive" : null;
        current.current.diagnose?.(request.requestId, "long_press_active", { reason: rejection || "accepted", state: event.state, durationMs: event.duration, pointers: event.numberOfPointers, hadGesture: !!previous });
        if (rejection) return;
        canTap.current = false; lastTap.current = null;
        gesture.current = { ...previous!, ...p!, moved: true, dragArmed: false };
        click("right");
      }).onEnd((event, success) => {
        current.current.diagnose?.(request.requestId, "long_press_end", { success, state: event.state, durationMs: event.duration, pointers: event.numberOfPointers });
      }).onFinalize((event, success) => { current.current.diagnose?.(request.requestId, "long_press_finalized", { state: event.state, success, durationMs: event.duration, pointers: event.numberOfPointers }); });
    return Gesture.Simultaneous(pan, tap, longPress);
  }, [ready, request.requestId]);
  if (!controller) return null;
  const viewing = opened && ["pending", "starting", "active"].includes(request.status);
  const unlocking = viewing && (request.pinKey || request.pinSent);
  const openLabel = request.target.kind === "computer" ? "Macを開く" : "リモート操作";
  const text = { color: theme.colors.textPrimary };
  const button = (label: string, onPress: () => void, disabled = false, icon?: ComponentProps<typeof MaterialCommunityIcons>["name"]) => <TouchableOpacity key={label} accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={[styles.button, icon && styles.iconButton, disabled && { opacity: 0.4 }]}>
    {icon ? <MaterialCommunityIcons name={icon} size={24} color={theme.colors.controlAccent} /> : <Text style={{ color: theme.colors.controlAccent }}>{label}</Text>}</TouchableOpacity>;
  const renderEpoch = imageEpoch.current;
  const imageLeft = fittedX + zoom.x, imageTop = fittedY + zoom.y;
  const screenPosition = ({ x, y }: Cursor) => ({
    left: imageLeft + x * fittedWidth * zoom.scale, top: imageTop + y * fittedHeight * zoom.scale,
  });
  const screen = <GestureDetector gesture={touchGesture}><View testID="browser-control-screen" onLayout={(event) => {
      const { width, height } = event.nativeEvent.layout;
      if (width !== viewport.width || (height || 0) !== viewport.height) {
        cancelGesture();
        const next = browserViewGeometry(width, height || 0, aspectRatio), previous = zoomRef.current;
        // Keep the same image center and scale when the keyboard or device changes the available area.
        const centerX = fittedWidth ? (geometry.width / 2 - fittedX - previous.x) / (fittedWidth * previous.scale) : 0.5;
        const centerY = fittedHeight ? (geometry.height / 2 - fittedY - previous.y) / (fittedHeight * previous.scale) : 0.5;
        const view = clampViewZoom(next, previous.scale, next.width / 2 - centerX * next.fittedWidth * previous.scale,
          next.height / 2 - centerY * next.fittedHeight * previous.scale);
        keepCursorVisible(next, view); updateZoom(view);
        setViewport({ width, height: height || 0 });
      }
    }} style={[styles.screen, fullscreen ? styles.fullscreenViewport : { aspectRatio }, { borderColor: theme.colors.borderStrong }]}>
      {frame && imageSource ? <Image key={`${renderEpoch}:${frame.width}x${frame.height}`} accessibilityLabel="Macのメイン画面" source={imageSource}
        style={{ position: "absolute", left: imageLeft, top: imageTop, width: fittedWidth * zoom.scale, height: fittedHeight * zoom.scale }}
        resizeMode="stretch" onLoad={() => {
          if (imageEpoch.current !== renderEpoch) return;
          if (latestFrame.current !== frame) {
            // A restored source can decode while waiting for a new remote frame. Do not ACK it yet.
            if (!latestFrame.current && !displayed.current) displayed.current = frame;
            return;
          }
          displayed.current = frame; setHasDisplay(true); controller.ack(request.requestId, frame.frameId);
          if (queuedFrame.current) {
            latestFrame.current = queuedFrame.current;
            queuedFrame.current = null;
            setFrame(latestFrame.current);
          }
        }} onError={() => {
          if (imageEpoch.current !== renderEpoch || latestFrame.current !== frame) return;
          clear(); controller.failDisplay(request.requestId, "render_failed");
        }} /> : <Text style={text}>{request.status === "active" ? "画面を読み込み中…" : "Macに接続中…"}</Text>}
      {request.viewState && request.viewState !== "retry" && <View testID="browser-control-loading" pointerEvents="none" style={styles.loading}>
        <ActivityIndicator testID="browser-control-spinner" size="small" color={theme.colors.controlAccent} /><Text style={[text, { fontSize: 12 }]}>{request.viewState === "reconnecting" ? "再接続中…" : "読み込み中…"}</Text>
      </View>}
      {request.viewState === "retry" && <View style={styles.loading}>{button("再接続", () => { void controller.command(request.requestId, "start"); }, false, "refresh")}</View>}
      {ready && ripple && <Animated.View testID="browser-control-click" pointerEvents="none" accessible={false}
        style={[styles.ripple, screenPosition(ripple), { opacity: ripple.opacity, transform: [{ scale: rippleScale }] }]}>
        <View style={{ flex: 1, borderRadius: 20, borderWidth: 3, borderColor: theme.colors.controlAccent }} />
      </Animated.View>}
      {ready && <View testID="browser-control-cursor" pointerEvents="none" accessible={false}
        style={{ position: "absolute", ...screenPosition(cursor) }}>
        <Svg width={20} height={26} viewBox="0 0 20 26"><Path d="M1 1 L1 20 L6 16 L10 24 L14 22 L10 14 L17 14 Z" fill="white" stroke="black" strokeWidth={1.5} strokeLinejoin="round" /></Svg>
      </View>}
      {(request.inputNotApplied || request.inputStatusUnknown) && <View testID="browser-control-notice" pointerEvents="none"
        style={[styles.loading, { top: "auto", bottom: 8, left: 8, flexDirection: "column", alignItems: "stretch" }]}>
        {request.inputNotApplied && <Text style={text}>画面が変わったため文字・キーを送信しませんでした。画面を確認して再入力してください。</Text>}
        {request.inputStatusUnknown && <Text style={text}>直前の操作が反映されたか確認してください。</Text>}
      </View>}
    </View></GestureDetector>;

  const body = <>
    {screen}
    <View testID="browser-control-actions" style={styles.actions}>
      {button(desktopKeyboardOpen ? "文字入力を閉じる" : "文字入力", () => {
        if (desktopKeyboardOpen) closeDesktopKeyboard(); else { keyboardGeneration.current++; setDesktopKeyboardOpen(true); }
      }, !ready || !NativeKeyboard || !focus?.editable, "keyboard-outline")}
      {NativeKeyboard ? <NativeKeyboard testID="browser-control-keyboard" accessibilityLabel="ペースト" accessibilityRole="button"
        accessibilityState={{ disabled: !keyboardRevision }} foregroundColor={theme.colors.controlAccent}
        focusRevision={keyboardRevision} keyboardOpen={desktopKeyboardOpen} kind={focus?.kind || "text"}
        onInput={({ nativeEvent: input }) => {
          const currentFocus = latestFocus.current;
          if (imageEpoch.current !== renderEpoch || !currentFocus?.editable || input.focusRevision !== `desktop:${keyboardGeneration.current}`) return;
          if (typeof input.text === "string" && input.text.length > 0 && input.text.length <= 4096) send({ type: "text", text: input.text, focusRevision: currentFocus.focusRevision });
          else if (input.key === "Backspace" || input.key === "Enter") send({ type: "key", key: input.key, focusRevision: currentFocus.focusRevision });
        }} style={styles.iconButton} /> : button("ペースト", () => {}, true, "clipboard-outline")}
      {button(fullscreen ? "インラインに戻す" : "全画面", () => switchFullscreen(!fullscreen), false, fullscreen ? "fullscreen-exit" : "fullscreen")}
      {button("閉じる", () => { cancelGesture(); clear(); setOpened(false); setFullscreen(false); }, false, "close")}
      {button("操作を完了", () => { const epoch = imageEpoch.current; void controller.command(request.requestId, "finish").then(() => {
        if (imageEpoch.current === epoch) { clear(); setOpened(false); setFullscreen(false); }
      }); }, false, "check")}
    </View>
  </>;
  return <View testID={`browser-control-${request.requestId}`} style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.borderStrong }]}>
    <Text style={[styles.title, text]}>Macを操作 · {formatMessageTimestampLabel(request.createdAt)}</Text>
    <Text style={text}>Mac全体（メイン画面）</Text><Text style={text}>{request.label}</Text>
    {request.inputStatusUnknown && !viewing && !request.viewState && <Text style={text}>直前の操作が反映されたか確認してください。</Text>}
    {!viewing && request.status !== "pending" && request.status !== "active" && <Text style={text}>{request.failureCode
      ? desktopFailureText[request.failureCode] : statusText[request.status]}</Text>}
    {!opened && (request.status === "pending" || request.canReopen) && <>
      {request.status === "pending" && <>
        <Text style={text}>画面と入力はAIへの回答・会話履歴に送信しません。</Text>
        <Text style={text}>メイン画面を表示し、Mac全体を操作します。パネルを開いている間だけ接続します。</Text>
      </>}
      <View style={styles.actions}>
        {request.status === "pending" && button("キャンセル", () => { void controller.command(request.requestId, "cancel"); })}
        {button(openLabel, () => setOpened(true))}
      </View>
    </>}
    {unlocking ? <UnlockCard request={request} initiallyOpened /> : viewing && (fullscreen
      ? <AppModal visible presentationStyle="fullScreen" animationType="none" onRequestClose={() => switchFullscreen(false)} testID="browser-control-fullscreen">
          <GestureHandlerRootView style={styles.fullscreenRoot}>
            <SafeAreaView style={[styles.fullscreenRoot, { backgroundColor: theme.colors.surface }]} accessibilityViewIsModal>
              <KeyboardAvoidingView style={styles.fullscreenBody} behavior={Platform.OS === "ios" ? "padding" : undefined} automaticOffset={Platform.OS === "ios"}>
                <Text style={text} numberOfLines={1}>Mac全体（メイン画面）</Text>
                {body}
              </KeyboardAvoidingView>
            </SafeAreaView>
          </GestureHandlerRootView>
        </AppModal> : body)}
  </View>;
}
const styles = StyleSheet.create({ card: { padding: 16, gap: 12, borderRadius: 12, borderWidth: 1, marginVertical: 8 },
  title: { fontSize: 15, fontWeight: "700" }, iconButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  screen: { width: "100%", borderWidth: 1, justifyContent: "center", alignItems: "center", overflow: "hidden" },
  ripple: { position: "absolute", width: 44, height: 44, marginLeft: -22, marginTop: -22, borderRadius: 22, borderWidth: 2, borderColor: "white" },
  fullscreenRoot: { flex: 1 }, fullscreenBody: { flex: 1, padding: 12, gap: 12 }, fullscreenViewport: { flex: 1, minHeight: 0 },
  loading: { position: "absolute", right: 8, top: 8, flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 8, padding: 6, backgroundColor: "rgba(128,128,128,0.85)" },
  button: { paddingVertical: 8, paddingHorizontal: 6 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 12, flexWrap: "wrap" } });

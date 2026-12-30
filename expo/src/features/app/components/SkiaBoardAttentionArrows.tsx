import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { Pressable, SafeAreaView, StyleSheet, Text, View, type LayoutRectangle } from "react-native";
import Reanimated, { runOnJS, useAnimatedReaction, useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import type { VisualTheme } from "../theme/visualThemes";
import { SKIA_BOARD_CARD_HEIGHT } from "../utils/skiaBoardSectionGeometry";

type Arrow = { dx: number; dy: number; cardId: string; blocking: boolean; count: number; distance: number };

export function SkiaBoardAttentionArrows({
  targets, positions, boardX, boardY, scale, cardWidth, viewport, opacity, theme, topInset, bottomInset, onPress,
}: {
  targets: { index: number; cardId: string; title: string; blocking: boolean }[];
  positions: SharedValue<{ x: number; y: number }[]>;
  boardX: SharedValue<number>;
  boardY: SharedValue<number>;
  scale: SharedValue<number>;
  cardWidth: number;
  viewport: { width: number; height: number };
  opacity: SharedValue<number>;
  theme: VisualTheme;
  topInset: number;
  bottomInset: number;
  onPress: (cardId: string, frame: LayoutRectangle) => void;
}) {
  const [frame, setFrame] = useState<LayoutRectangle | null>(null);
  const [arrows, setArrows] = useState<Arrow[]>([]);
  const pulse = useAnimatedStyle(() => ({
    opacity: 0.6 + opacity.value * 0.4,
    transform: [{ translateX: (opacity.value - 1) * 5 }],
  }));

  // Pan, pinch, inertia and card dragging all update the same screen projection.
  // Only changes to the visible set of buttons need a React render.
  useAnimatedReaction(() => {
    const groups: Arrow[] = [];
    const width = cardWidth * scale.value;
    const height = SKIA_BOARD_CARD_HEIGHT * scale.value;
    for (const { index, cardId, blocking } of targets) {
      const position = positions.value[index];
      if (!position) continue;
      const x = boardX.value + position.x * scale.value;
      const y = boardY.value + position.y * scale.value;
      const dx = x + width <= 0 ? -1 : x >= viewport.width ? 1 : 0;
      const dy = y + height <= 0 ? -1 : y >= viewport.height ? 1 : 0;
      if (!dx && !dy) continue;
      const distance = Math.hypot(x + (width - viewport.width) / 2, y + (height - viewport.height) / 2);
      const group = groups.find((entry) => entry.dx === dx && entry.dy === dy);
      if (!group) groups.push({ dx, dy, cardId, blocking, count: 1, distance });
      else {
        group.count++;
        // Prefer a paused session over a nearer alert in the same direction.
        if (blocking !== group.blocking ? blocking : distance < group.distance) {
          group.blocking = blocking;
          group.cardId = cardId;
          group.distance = distance;
        }
      }
    }
    return groups;
  }, (next, previous) => {
    if (next.length !== previous?.length || next.some(({ dx, dy, cardId, count }, i) =>
      dx !== previous[i].dx || dy !== previous[i].dy || cardId !== previous[i].cardId || count !== previous[i].count
    )) runOnJS(setArrows)(next);
  });

  const size = frame ? Math.min(44, frame.width / 3, frame.height / 3) : 0;
  return (
    <SafeAreaView pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <View
        pointerEvents="box-none"
        testID="skia-attention-arrows"
        style={{ flex: 1, marginHorizontal: 6, marginTop: topInset, marginBottom: bottomInset }}
        onLayout={(event) => setFrame(event.nativeEvent.layout)}
      >
        {frame && size > 0 && arrows.map(({ dx, dy, cardId, count }) => {
          const target = targets.find((entry) => entry.cardId === cardId);
          if (!target) return null;
          const color = target.blocking ? theme.colors.warningBorderStrong : theme.colors.primaryAction;
          const glow = { textShadowColor: color, textShadowRadius: 6, textShadowOffset: { width: 0, height: 0 } };
          return (
            <Pressable
              key={cardId}
              testID={`skia-attention-arrow-${cardId}`}
              accessibilityRole="button"
              accessibilityLabel={`${target.blocking ? "回答待ちのパネル" : "重要なパネル"}「${target.title}」へ移動${count > 1 ? `、同じ方向に${count}件` : ""}`}
              onPress={() => onPress(cardId, frame)}
              style={{
                position: "absolute", width: size, height: size,
                left: (dx + 1) * (frame.width - size) / 2, top: (dy + 1) * (frame.height - size) / 2,
                alignItems: "center", justifyContent: "center",
              }}
            >
              <View style={{ transform: [{ rotate: `${Math.atan2(dy, dx)}rad` }] }}>
                <Reanimated.View style={[{ flexDirection: "row" }, pulse]}>
                  <Ionicons name="chevron-forward" size={size * 0.72} color={color} style={[glow, { opacity: 0.55 }]} />
                  <Ionicons name="chevron-forward" size={size * 0.72} color={color} style={[glow, { marginLeft: -size * 0.45 }]} />
                </Reanimated.View>
              </View>
              {count > 1 && <Text style={{
                position: "absolute", top: -5, right: -2, fontSize: 11, fontWeight: "800", paddingHorizontal: 4,
                backgroundColor: color, color: theme.colors.textOnAccent, borderRadius: 9, overflow: "hidden",
                minWidth: 18, lineHeight: 16, textAlign: "center", borderWidth: 1, borderColor: theme.colors.floatingSurface,
              }}>{count}</Text>}
            </Pressable>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

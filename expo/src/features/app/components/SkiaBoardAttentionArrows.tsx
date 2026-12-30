import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { Pressable, SafeAreaView, StyleSheet, Text, type LayoutRectangle } from "react-native";
import Reanimated, { runOnJS, useAnimatedReaction, useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import type { VisualTheme } from "../theme/visualThemes";
import { SKIA_BOARD_CARD_HEIGHT } from "../utils/skiaBoardSectionGeometry";

type Arrow = { dx: number; dy: number; cardId: string; count: number; distance: number };

export function SkiaBoardAttentionArrows({
  targets, positions, boardX, boardY, scale, cardWidth, viewport, opacity, theme, topInset, bottomInset, onPress,
}: {
  targets: { index: number; cardId: string; title: string }[];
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
  const pulse = useAnimatedStyle(() => ({ opacity: opacity.value }));

  // Pan, pinch, inertia and card dragging all update the same screen projection.
  // Only changes to the visible set of buttons need a React render.
  useAnimatedReaction(() => {
    const groups: Arrow[] = [];
    const width = cardWidth * scale.value;
    const height = SKIA_BOARD_CARD_HEIGHT * scale.value;
    for (const { index, cardId } of targets) {
      const position = positions.value[index];
      if (!position) continue;
      const x = boardX.value + position.x * scale.value;
      const y = boardY.value + position.y * scale.value;
      const dx = x + width <= 0 ? -1 : x >= viewport.width ? 1 : 0;
      const dy = y + height <= 0 ? -1 : y >= viewport.height ? 1 : 0;
      if (!dx && !dy) continue;
      const distance = Math.hypot(x + (width - viewport.width) / 2, y + (height - viewport.height) / 2);
      const group = groups.find((entry) => entry.dx === dx && entry.dy === dy);
      if (!group) groups.push({ dx, dy, cardId, count: 1, distance });
      else {
        group.count++;
        if (distance < group.distance) {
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
      <Reanimated.View
        pointerEvents="box-none"
        testID="skia-attention-arrows"
        style={[{ flex: 1, marginHorizontal: 6, marginTop: topInset, marginBottom: bottomInset }, pulse]}
        onLayout={(event) => setFrame(event.nativeEvent.layout)}
      >
        {frame && size > 0 && arrows.map(({ dx, dy, cardId, count }) => {
          const target = targets.find((entry) => entry.cardId === cardId);
          if (!target) return null;
          return (
            <Pressable
              key={cardId}
              testID={`skia-attention-arrow-${cardId}`}
              accessibilityRole="button"
              accessibilityLabel={`重要なパネル「${target.title}」へ移動${count > 1 ? `、同じ方向に${count}件` : ""}`}
              onPress={() => onPress(cardId, frame)}
              style={{
                position: "absolute", width: size, height: size, borderRadius: size / 2,
                left: (dx + 1) * (frame.width - size) / 2, top: (dy + 1) * (frame.height - size) / 2,
                alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.floatingSurface,
                borderWidth: 2, borderColor: theme.colors.warningBorderStrong,
              }}
            >
              <Ionicons name="arrow-forward" size={size * 0.62} color={theme.colors.warningText}
                style={{ transform: [{ rotate: `${Math.atan2(dy, dx)}rad` }] }} />
              {count > 1 && <Text style={{
                position: "absolute", top: -3, right: -3, fontSize: 11, fontWeight: "800", paddingHorizontal: 3,
                backgroundColor: theme.colors.floatingSurface, color: theme.colors.warningText, borderRadius: 8,
              }}>{count}</Text>}
            </Pressable>
          );
        })}
      </Reanimated.View>
    </SafeAreaView>
  );
}

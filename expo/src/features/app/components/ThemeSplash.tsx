import { useCallback, useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, Text, View } from "react-native";

import { useReduceMotionEnabled } from "../hooks/useReduceMotionEnabled";
import { useVisualTheme } from "../theme/VisualThemeContext";
import { createStylesByTheme, type VisualTheme } from "../theme/visualThemes";
import { SPLASH_FAIL_OPEN_MS } from "../theme/themeSplashTiming";

type ThemeSplashProps = {
  ready: boolean;
  onReady?: () => void;
  onDismiss: () => void;
};

const ANIMATION_FAIL_OPEN_BUFFER_MS = 250;

export function ThemeSplash({ ready, onReady, onDismiss }: ThemeSplashProps) {
  const { theme, themeId } = useVisualTheme();
  const styles = stylesByTheme[themeId];
  const reduceMotion = useReduceMotionEnabled();
  const opacity = useRef(new Animated.Value(1)).current;
  const markOpacity = useRef(new Animated.Value(1)).current;
  const readySignaledRef = useRef(false);
  const animationGenerationRef = useRef(0);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  const signalReady = useCallback(() => {
    if (readySignaledRef.current) return;
    readySignaledRef.current = true;
    onReadyRef.current?.();
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      signalReady();
      onDismiss();
    }, SPLASH_FAIL_OPEN_MS);
    return () => clearTimeout(timer);
  }, [onDismiss, signalReady]);

  useEffect(() => {
    if (ready) signalReady();
  }, [ready, signalReady]);

  useEffect(() => {
    if (!ready || reduceMotion === null) return;
    const generation = ++animationGenerationRef.current;
    const completeAnimation = () => {
      if (animationGenerationRef.current === generation) onDismiss();
    };
    opacity.setValue(1);
    markOpacity.setValue(1);

    const motion = theme.motion.splash;
    const animationTimer = setTimeout(
      completeAnimation,
      motion.durationMs + ANIMATION_FAIL_OPEN_BUFFER_MS
    );
    let animation: Animated.CompositeAnimation;

    if (reduceMotion) {
      animation = Animated.timing(opacity, {
        toValue: 0,
        duration: 140,
        useNativeDriver: false,
      });
    } else {
      const flashDuration = motion.flashDurationMs * motion.flashCount * 2;
      const fade = Animated.timing(opacity, {
        toValue: 0,
        duration: Math.max(120, motion.durationMs - flashDuration),
        easing: Easing.out(Easing.quad),
        useNativeDriver: false,
      });
      if (motion.flashCount > 0) {
        animation = Animated.parallel([
          Animated.loop(
            Animated.sequence([
              Animated.timing(markOpacity, {
                toValue: motion.flashOpacity,
                duration: motion.flashDurationMs,
                easing: Easing.linear,
                useNativeDriver: false,
              }),
              Animated.timing(markOpacity, {
                toValue: 1,
                duration: motion.flashDurationMs,
                easing: Easing.linear,
                useNativeDriver: false,
              }),
            ]),
            { iterations: motion.flashCount }
          ),
          Animated.sequence([Animated.delay(flashDuration), fade]),
        ]);
      } else {
        animation = fade;
      }
    }
    animation.start(({ finished }) => {
      if (finished) completeAnimation();
    });

    return () => {
      if (animationGenerationRef.current === generation) {
        animationGenerationRef.current += 1;
      }
      clearTimeout(animationTimer);
      animation.stop();
    };
  }, [markOpacity, onDismiss, opacity, ready, reduceMotion, theme.motion.splash]);

  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="auto"
      style={[styles.root, { opacity }]}
      testID="theme-splash"
    >
      <Animated.View style={[styles.mark, { opacity: markOpacity }]}>
        <View style={styles.markLine} />
        <Text style={styles.title}>BITTY</Text>
        <View style={styles.markLine} />
      </Animated.View>
    </Animated.View>
  );
}

function createStyles(theme: VisualTheme) {
  return StyleSheet.create({
    root: {
      ...StyleSheet.absoluteFillObject,
      zIndex: 10_000,
      elevation: 10_000,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.colors.canvas,
    },
    mark: {
      width: 176,
      gap: 12,
      alignItems: "center",
    },
    markLine: {
      width: "100%",
      height: theme.borders.thin,
      backgroundColor: theme.colors.accent,
    },
    title: {
      color: theme.colors.textPrimary,
      fontSize: 30,
      lineHeight: 36,
      fontWeight: "800",
      letterSpacing: 8,
    },
  });
}

const stylesByTheme = createStylesByTheme(createStyles);

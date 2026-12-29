import { useState } from "react";
import { Image, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { MediaIdentity, MediaImage } from "../../agent/media";
import { useChatThumbnail } from "../hooks/useChatThumbnail";
import type { MediaConnection } from "../utils/chatMedia";
import { useVisualTheme } from "../theme/VisualThemeContext";

export function ComposerImageAttachment({ uri, image, identity, connection, label, disabled, onRemove }: {
  uri?: string; image?: MediaImage; identity?: MediaIdentity; connection: MediaConnection;
  label: string; disabled: boolean; onRemove: () => void;
}) {
  const { theme } = useVisualTheme();
  const [failedLocalScope, setFailedLocalScope] = useState("");
  const localScope = JSON.stringify([connection.runnerUrl, connection.runnerToken,
    identity?.storeId, identity?.subjectId, uri, image?.mediaId, image?.revision]);
  const localUri = identity && uri?.startsWith("file://") && failedLocalScope !== localScope ? uri : undefined;
  const remote = useChatThumbnail(connection, identity, image, !localUri);
  const previewUri = localUri || remote?.uri;
  return <View style={[styles.frame, { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border }]}>
    {previewUri ? <Image accessibilityLabel={label} source={{ uri: previewUri }} style={styles.image}
      resizeMode="contain" resizeMethod="resize" onError={() => { if (localUri) setFailedLocalScope(localScope); else remote?.onError?.(); }} />
      : remote?.retry ? <TouchableOpacity accessibilityRole="button" onPress={remote.retry}>
          <Text style={{ color: theme.colors.primaryAction }}>再読み込み</Text>
        </TouchableOpacity>
      : <Text style={{ color: theme.colors.textSecondary }}>{label}</Text>}
    <TouchableOpacity accessibilityLabel={`${label} を取り除く`} disabled={disabled} onPress={onRemove}
      hitSlop={6} style={[styles.remove, { backgroundColor: theme.colors.surface, opacity: disabled ? 0.5 : 1 }]}>
      <Ionicons name="close-circle" size={22} color={theme.colors.textSecondary} />
    </TouchableOpacity>
  </View>;
}

const styles = StyleSheet.create({
  frame: { width: 72, height: 72, borderRadius: 8, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  image: { width: 70, height: 70, borderRadius: 7 },
  remove: { position: "absolute", top: 2, right: 2, borderRadius: 12 },
});

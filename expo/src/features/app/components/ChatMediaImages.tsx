import { useEffect, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import type { MediaIdentity, MediaImage } from "../../agent/media";
import { useChatThumbnail } from "../hooks/useChatThumbnail";
import { mediaHeaders, mediaUrl, type MediaConnection } from "../utils/chatMedia";
import { ImageViewer } from "./ImageViewer";
import { useVisualTheme } from "../theme/VisualThemeContext";

export function ChatMediaImages({ images, identity, connection, active = true }: {
  images: MediaImage[]; identity?: MediaIdentity; connection: MediaConnection; active?: boolean;
}) {
  return <View style={styles.images}>{images.map((image) => <ChatMediaImage key={image.mediaId}
    image={image} identity={identity} connection={connection} active={active} />)}</View>;
}

function ChatMediaImage({ image, identity, connection, active }: { image: MediaImage; identity?: MediaIdentity; connection: MediaConnection; active: boolean }) {
  const { theme } = useVisualTheme();
  const thumbnail = useChatThumbnail(connection, identity, image, active);
  const [expanded, setExpanded] = useState(false);
  const scope = JSON.stringify([identity?.storeId, identity?.subjectId, image.mediaId, image.revision]);
  useEffect(() => {
    setExpanded(false);
  }, [scope, image.status, active, connection.runnerUrl, connection.runnerToken]);
  const original = identity ? { uri: mediaUrl(connection, `/${encodeURIComponent(image.mediaId)}?variant=original`), headers: mediaHeaders(connection) } : null;
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={thumbnail?.retry ? "タップして再読み込み" : "画像を拡大"} disabled={!original || image.status !== "ready"}
      onPress={thumbnail?.retry ?? (() => setExpanded(true))} style={[styles.frame, { backgroundColor: theme.colors.surfaceSubtle,
        aspectRatio: image.width > 0 && image.height > 0 ? Math.max(0.35, Math.min(3, image.width / image.height)) : 1.5 }]}>
      {thumbnail?.uri
        ? <Image accessibilityLabel="画像プレビュー" source={{ uri: thumbnail.uri }} onError={thumbnail.onError} style={StyleSheet.absoluteFill} resizeMode="contain" />
        : <Text style={{ color: theme.colors.textSecondary }}>{thumbnail?.retry ? "タップして再読み込み" : image.status === "importing" ? "画像を保存中…" : image.status === "unavailable" ? "画像を取得できません" : "画像"}</Text>}
    </Pressable>
    {expanded && original ? <ImageViewer source={original} onRequestClose={() => setExpanded(false)} /> : null}
  </>;
}
const styles = StyleSheet.create({
  images: { gap: 8, marginVertical: 8 },
  frame: { width: 240, maxWidth: "100%", maxHeight: 320, borderRadius: 8, overflow: "hidden", alignItems: "center", justifyContent: "center" },
});

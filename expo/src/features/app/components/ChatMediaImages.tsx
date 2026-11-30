import { useEffect, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import type { MediaIdentity, MediaImage } from "../../agent/media";
import { acquireChatThumbnail } from "../utils/chatMediaThumbnailCache";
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
  const [thumbnail, setThumbnail] = useState<{ uri: string; scope: string } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const scope = JSON.stringify([identity?.storeId, identity?.subjectId, image.mediaId, image.revision]);
  useEffect(() => {
    let disposed = false;
    let release: (() => void) | undefined;
    setExpanded(false);
    if (active && identity && image.status === "ready") {
      void acquireChatThumbnail(connection, identity, image).then((result) => {
        if (disposed) result.release();
        else { release = result.release; setThumbnail({ uri: result.uri, scope }); }
      }).catch(() => {});
    }
    return () => { disposed = true; release?.(); };
  }, [scope, image.status, active, connection.runnerUrl, connection.runnerToken]);
  const original = identity ? { uri: mediaUrl(connection, `/${encodeURIComponent(image.mediaId)}?variant=original`), headers: mediaHeaders(connection) } : null;
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel="画像を拡大" disabled={!original || image.status !== "ready"}
      onPress={() => setExpanded(true)} style={[styles.frame, { backgroundColor: theme.colors.surfaceSubtle,
        aspectRatio: image.width > 0 && image.height > 0 ? Math.max(0.35, Math.min(3, image.width / image.height)) : 1.5 }]}>
      {active && thumbnail?.scope === scope && image.status === "ready"
        ? <Image source={{ uri: thumbnail.uri }} style={StyleSheet.absoluteFill} resizeMode="contain" />
        : <Text style={{ color: theme.colors.textSecondary }}>{image.status === "importing" ? "画像を保存中…" : image.status === "unavailable" ? "画像を取得できません" : "画像"}</Text>}
    </Pressable>
    {expanded && original ? <ImageViewer source={original} onRequestClose={() => setExpanded(false)} /> : null}
  </>;
}
const styles = StyleSheet.create({
  images: { gap: 8, marginVertical: 8 },
  frame: { width: 240, maxWidth: "100%", maxHeight: 320, borderRadius: 8, overflow: "hidden", alignItems: "center", justifyContent: "center" },
});

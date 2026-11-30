import { useEffect, useState } from "react";
import type { MediaIdentity, MediaImage } from "../../agent/media";
import type { MediaConnection } from "../utils/chatMedia";
import { acquireChatThumbnail } from "../utils/chatMediaThumbnailCache";

export function useChatThumbnail(connection: MediaConnection, identity: MediaIdentity | undefined, image: MediaImage | undefined, active = true) {
  const [thumbnail, setThumbnail] = useState<{ uri: string; scope: string } | null>(null);
  const scope = JSON.stringify([connection.runnerUrl, connection.runnerToken,
    identity?.storeId, identity?.subjectId, image?.mediaId, image?.revision]);
  const enabled = active && Boolean(identity) && image?.status === "ready";
  useEffect(() => {
    let disposed = false;
    let release: (() => void) | undefined;
    setThumbnail(null);
    if (enabled && identity && image) {
      void acquireChatThumbnail(connection, identity, image).then((result) => {
        if (disposed) result.release();
        else { release = result.release; setThumbnail({ uri: result.uri, scope }); }
      }).catch(() => {});
    }
    return () => { disposed = true; release?.(); };
  }, [scope, enabled]);
  return enabled && thumbnail?.scope === scope ? thumbnail.uri : undefined;
}

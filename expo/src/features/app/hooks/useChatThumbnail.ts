import { useEffect, useState } from "react";
import type { MediaIdentity, MediaImage } from "../../agent/media";
import type { MediaConnection } from "../utils/chatMedia";
import { createChatMediaRetry } from "../utils/chatMediaRetry";
import { acquireChatThumbnail } from "../utils/chatMediaThumbnailCache";

type Thumbnail = { scope: string; uri?: string; onError?: () => void; retry?: () => void };

export function useChatThumbnail(connection: MediaConnection, identity: MediaIdentity | undefined, image: MediaImage | undefined, active = true) {
  const [thumbnail, setThumbnail] = useState<Thumbnail>();
  const scope = JSON.stringify([connection.runnerUrl, connection.runnerToken,
    identity?.storeId, identity?.subjectId, image?.mediaId, image?.revision]);
  const enabled = active && Boolean(identity) && image?.status === "ready";
  useEffect(() => {
    setThumbnail(undefined);
    if (!enabled || !identity || !image) return;
    const controller = new AbortController();
    let lease: Awaited<ReturnType<typeof acquireChatThumbnail>> | undefined;
    const load = () => {
      setThumbnail(undefined);
      void acquireChatThumbnail(connection, identity, image, controller.signal).then((result) => {
        if (controller.signal.aborted) return result.release();
        lease = result;
        setThumbnail({ scope, uri: result.uri, onError() {
          if (controller.signal.aborted || lease !== result) return;
          result.invalidate();
          result.release();
          lease = undefined;
          setThumbnail(undefined);
          recovery.failed();
        } });
      }).catch((error) => { if (!controller.signal.aborted) recovery.failed(error); });
    };
    const recovery = createChatMediaRetry(load, (retry) => setThumbnail({ scope, retry }));
    load();
    return () => { controller.abort(); recovery.reset(); lease?.release(); };
  }, [scope, enabled]);
  return enabled && thumbnail?.scope === scope ? thumbnail : undefined;
}

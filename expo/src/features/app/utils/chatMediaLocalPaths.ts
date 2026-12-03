import * as FileSystem from "expo-file-system/legacy";

// Persist only paths inside the app's image directories. iOS changes the data
// container UUID on updates; legacy absolute URIs are resolved in today's
// Documents directory only after both their container and owned suffix match.
export function chatMediaLocalImagePath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let path = value;
  if (FileSystem.documentDirectory && path.startsWith(FileSystem.documentDirectory)) {
    path = path.slice(FileSystem.documentDirectory.length);
  } else if (path.startsWith("file:")) {
    const legacy = /^file:\/\/\/(?:private\/)?var\/mobile\/Containers\/Data\/Application\/[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}\/Documents\/(.+)$/.exec(path);
    if (!legacy) return undefined;
    path = legacy[1];
  }
  return /^(?:chat-media-drafts\/[a-f0-9]{64}\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|chat-media-staging\/[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})$/.test(path)
    ? path : undefined;
}

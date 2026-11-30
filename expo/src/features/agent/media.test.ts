import { mediaScopeKey, mergeMediaImages, parseMediaImages } from "./media";

const image = { type: "image", mediaId: "media_1", mimeType: "image/png", byteSize: 123, width: 10, height: 20, status: "ready", revision: 2 };

test("history descriptors discard source bytes, URLs, paths and unknown fields", () => {
  expect(parseMediaImages([{ ...image, result: "BASE64", uri: "data:image/png;base64,AAAA", savedPath: "/private/file" }]))
    .toEqual([image]);
  expect(parseMediaImages([{ ...image, mediaId: "../escape" }, { ...image, mediaId: "data:image/png;base64,AAAA" }])).toEqual([]);
  expect(parseMediaImages(Array(20).fill(image))).toHaveLength(8);
});

test("a late started/replay descriptor cannot regress ready state", () => {
  const current = parseMediaImages([image]);
  const stale = parseMediaImages([{ ...image, status: "importing", revision: 1 }]);
  expect(mergeMediaImages(current, stale)).toEqual(current);
  expect(mergeMediaImages(current, [])).toEqual([]);
});

test("cache identity separates stores, owners, backends and sessions", () => {
  const keys = [
    mediaScopeKey({ storeId: "a", subjectId: "owner" }, "codex", "s"),
    mediaScopeKey({ storeId: "b", subjectId: "owner" }, "codex", "s"),
    mediaScopeKey({ storeId: "a", subjectId: "other" }, "codex", "s"),
    mediaScopeKey({ storeId: "a", subjectId: "owner" }, "claude", "s"),
    mediaScopeKey({ storeId: "a", subjectId: "owner" }, "codex", "t"),
  ];
  expect(new Set(keys).size).toBe(5);
});

import { Alert } from "react-native";
import { fetchRunnerTextFileContent } from "./runnerFileContent";
import {
  createRunnerFileTarget,
  getRunnerFileOpenKind,
  getRunnerMediaKind,
  getRunnerFileViewerKind,
  getRunnerFileLocation,
  isRunnerEditableTextFile,
  openRunnerFile,
  openRunnerFileContextMenu,
  type RunnerFileViewerTarget,
} from "./runnerFileContextMenu";

jest.mock("expo-clipboard", () => ({
  setStringAsync: jest.fn(() => Promise.resolve()),
}));

jest.mock("./runnerFileContent", () => ({
  fetchRunnerTextFileContent: jest.fn(),
}));

const fetchRunnerTextFileContentMock = fetchRunnerTextFileContent as jest.Mock;

type AlertButton = {
  text: string;
  style?: string;
  onPress?: () => void;
};

function flushPromises() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function openContextMenuButtons(params: {
  filePath: string;
  rootDir?: string;
  onOpenFile?: (target: RunnerFileViewerTarget) => void;
  onRequestEdit?: (target: { path: string; name: string; rootDirectory?: string }) => void;
  allowMutate?: boolean;
  onSpeakText?: (text: string, target: { path: string; name: string }) => void;
  showInfoToast?: (textRaw: unknown) => void;
  skiaBoard?: {
    hasFile: (rootDirectory: string, path: string) => boolean;
    addFile?: (file: { rootDir: string; path: string; name: string }) => void;
    removeFile?: (rootDirectory: string, path: string) => void;
  };
}): AlertButton[] {
  const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  openRunnerFileContextMenu({
    filePathRaw: params.filePath,
    fileNameRaw: "",
    runnerUrl: "http://runner.test",
    runnerToken: "token",
    rootDir: params.rootDir || "project",
    getPathLabel: (pathRaw) => String(pathRaw || ""),
    showInfoToast: params.showInfoToast || (() => {}),
    onOpenMedia: () => {},
    onOpenFile: params.onOpenFile,
    onRequestEdit: params.onRequestEdit,
    allowMutate: params.allowMutate,
    onSpeakText: params.onSpeakText,
    skiaBoard: params.skiaBoard,
  });
  expect(alertSpy).toHaveBeenCalledTimes(1);
  const buttons = (alertSpy.mock.calls[0][2] || []) as AlertButton[];
  alertSpy.mockRestore();
  return buttons;
}

afterEach(() => {
  jest.restoreAllMocks();
  fetchRunnerTextFileContentMock.mockReset();
});

test("getRunnerFileViewerKind detects supported extensions case-insensitively", () => {
  expect(getRunnerFileViewerKind("docs/index.html")).toBe("html");
  expect(getRunnerFileViewerKind("docs/INDEX.HTM")).toBe("html");
  expect(getRunnerFileViewerKind("diagrams/ARCHITECTURE.DRAWIO")).toBe("drawio");
  expect(getRunnerFileViewerKind("tasks/TODAY.CHECKLIST")).toBe("checklist");
  expect(getRunnerFileViewerKind("docs/readme.md")).toBeNull();
  expect(getRunnerFileViewerKind("Makefile")).toBeNull();
  expect(getRunnerFileViewerKind("")).toBeNull();
});

test("classifies every default open behavior at one extension boundary", () => {
  expect(getRunnerFileOpenKind("docs/readme.MD")).toBe("text");
  expect(getRunnerFileOpenKind("notes.TXT")).toBe("text");
  expect(getRunnerFileOpenKind("docs/index.html")).toBe("html");
  expect(getRunnerFileOpenKind("tasks/today.checklist")).toBe("checklist");
  expect(getRunnerFileOpenKind("images/map.png")).toBe("image");
  expect(getRunnerFileOpenKind("videos/clip.mp4")).toBe("video");
  expect(getRunnerFileOpenKind("Makefile")).toBeNull();
});

test("routes checklist files only to the dedicated viewer", () => {
  expect(getRunnerFileViewerKind("tasks/today.checklist")).toBe("checklist");
  expect(isRunnerEditableTextFile("tasks/today.checklist")).toBe(false);
});

test.each([
  ["docs/report.html", "html"],
  ["diagrams/architecture.drawio", "drawio"],
  ["tasks/today.checklist", "checklist"],
] as const)("shows an open button for %s and passes its viewer kind", (filePath, kind) => {
  const onOpenFile = jest.fn();
  const buttons = openContextMenuButtons({ filePath, onOpenFile });
  const openButton = buttons.find((button) => button.text === "開く");
  expect(openButton).toBeDefined();
  openButton?.onPress?.();
  expect(onOpenFile).toHaveBeenCalledWith(expect.objectContaining({
    kind,
    path: filePath,
    name: filePath,
    rootDirectory: "project",
  }));
});

test.each([
  ["/work/other/tasks/today.checklist", "checklist"],
  ["/work/other/report.html", "html"],
] as const)("opens root-external absolute %s from its safe file location", (filePath, kind) => {
  const onOpenFile = jest.fn();
  const buttons = openContextMenuButtons({
    filePath,
    rootDir: "/work/current",
    onOpenFile,
  });
  buttons.find((button) => button.text === "開く")?.onPress?.();
  expect(onOpenFile).toHaveBeenCalledWith(expect.objectContaining({
    kind,
    path: filePath,
    name: filePath,
    rootDirectory: filePath.slice(0, filePath.lastIndexOf("/")),
  }));
});

test("keeps relative viewer paths with normalized POSIX and Windows roots", () => {
  expect(getRunnerFileLocation("docs/report.html", "/work/current")).toEqual({
    path: "docs/report.html",
    rootDirectory: "/work/current",
  });
  expect(getRunnerFileLocation("report.html", "/")).toEqual({
    path: "report.html",
    rootDirectory: "/",
  });
  expect(getRunnerFileLocation("report.html", "C:/")).toEqual({
    path: "report.html",
    rootDirectory: "C:/",
  });
});

test("keeps absolute paths owned by POSIX or Windows drive roots", () => {
  expect(getRunnerFileLocation("/report.html", "/")).toEqual({
    path: "/report.html",
    rootDirectory: "/",
  });
  expect(getRunnerFileLocation("/work/current/report.html", "/work/current")).toEqual({
    path: "/work/current/report.html",
    rootDirectory: "/work/current",
  });
  expect(getRunnerFileLocation("C:/report.html", "C:/")).toEqual({
    path: "C:/report.html",
    rootDirectory: "C:/",
  });
});

test("uses the correct POSIX or drive root for external root-level files", () => {
  expect(getRunnerFileLocation("/report.html", "/work/current")).toEqual({
    path: "/report.html",
    rootDirectory: "/",
  });
  expect(getRunnerFileLocation("D:/report.html", "C:/work/current")).toEqual({
    path: "D:/report.html",
    rootDirectory: "D:/",
  });
});

test("hides the open button when onOpenFile is not provided", () => {
  const buttons = openContextMenuButtons({ filePath: "docs/report.html" });
  expect(buttons.some((button) => button.text === "開く")).toBe(false);
});

test("shows the open button for editable text files", () => {
  const onRequestEdit = jest.fn();
  const buttons = openContextMenuButtons({
    filePath: "docs/readme.md",
    onRequestEdit,
    allowMutate: true,
  });
  const openButton = buttons.find((button) => button.text === "開く");
  expect(openButton).toBeDefined();
  expect(buttons.some((button) => button.text === "編集")).toBe(false);
  openButton?.onPress?.();
  expect(onRequestEdit).toHaveBeenCalledWith(expect.objectContaining({
    path: "docs/readme.md",
    name: "docs/readme.md",
    rootDirectory: "project",
  }));
});

test.each(["docs/readme.md", "notes.txt"])(
  "keeps open, copy, and speech actions together for %s",
  (filePath) => {
    const buttons = openContextMenuButtons({
      filePath,
      onRequestEdit: jest.fn(),
      onSpeakText: jest.fn(),
      allowMutate: true,
    });

    expect(buttons.map((button) => button.text)).toEqual(expect.arrayContaining([
      "開く",
      "ファイル内容をコピー",
      "読み上げ",
    ]));
  },
);

test("does not expose text editing from a read-only context", () => {
  const onRequestEdit = jest.fn();
  const buttons = openContextMenuButtons({
    filePath: "docs/readme.md",
    onRequestEdit,
    allowMutate: false,
  });

  expect(buttons.some((button) => button.text === "開く")).toBe(false);
  const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  expect(openRunnerFile({
    filePathRaw: "docs/readme.md",
    runnerUrl: "http://runner.test",
    runnerToken: "token",
    rootDir: "/workspace",
    getPathLabel: String,
    showInfoToast: jest.fn(),
    onOpenMedia: jest.fn(),
    onRequestEdit,
    allowMutate: false,
  })).toBe(false);
  expect(onRequestEdit).not.toHaveBeenCalled();
  expect(alertSpy).toHaveBeenCalledWith(
    "開けません",
    "docs/readme.md に対応する表示方法がありません。",
  );
});

test("hides the open button for unsupported files", () => {
  const onOpenFile = jest.fn();
  const buttons = openContextMenuButtons({
    filePath: "docs/data.json",
    onOpenFile,
  });
  expect(buttons.some((button) => button.text === "開く")).toBe(false);
});

test("opens files directly with the same viewer and media behavior as the context menu", () => {
  const onOpenFile = jest.fn();
  const onOpenMedia = jest.fn();
  const common = {
    fileNameRaw: "",
    runnerUrl: "http://runner.test",
    runnerToken: "token",
    rootDir: "/workspace",
    getPathLabel: (pathRaw: unknown) => String(pathRaw || ""),
    showInfoToast: jest.fn(),
    onOpenMedia,
    onOpenFile,
  };

  expect(openRunnerFile({ ...common, filePathRaw: "tasks/today.checklist" })).toBe(true);
  expect(onOpenFile).toHaveBeenCalledWith(expect.objectContaining({
    kind: "checklist",
    path: "tasks/today.checklist",
    name: "tasks/today.checklist",
    rootDirectory: "/workspace",
  }));

  expect(openRunnerFile({ ...common, filePathRaw: "images/map.png" })).toBe(true);
  expect(onOpenMedia).toHaveBeenCalledWith(expect.objectContaining({
    kind: "image",
    path: "images/map.png",
    runnerToken: "token",
  }));
});

test("opens text files directly in the editor with their safe location", () => {
  const onRequestEdit = jest.fn();
  const common = {
    fileNameRaw: "",
    runnerUrl: "http://runner.test",
    runnerToken: "token",
    rootDir: "/workspace",
    getPathLabel: (pathRaw: unknown) => String(pathRaw || ""),
    showInfoToast: jest.fn(),
    onOpenMedia: jest.fn(),
    onOpenFile: jest.fn(),
    onRequestEdit,
    allowMutate: true,
  };

  expect(openRunnerFile({ ...common, filePathRaw: "docs/readme.md" })).toBe(true);
  expect(onRequestEdit).toHaveBeenLastCalledWith(expect.objectContaining({
    path: "docs/readme.md",
    name: "docs/readme.md",
    rootDirectory: "/workspace",
  }));

  expect(openRunnerFile({ ...common, filePathRaw: "/external/notes.txt" })).toBe(true);
  expect(onRequestEdit).toHaveBeenLastCalledWith(expect.objectContaining({
    path: "/external/notes.txt",
    name: "/external/notes.txt",
    rootDirectory: "/external",
  }));
});

test("shows an explicit fallback when a file type has no default open behavior", () => {
  const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});

  expect(openRunnerFile({
    filePathRaw: "docs/data.json",
    fileNameRaw: "data.json",
    runnerUrl: "http://runner.test",
    runnerToken: "token",
    rootDir: "/workspace",
    getPathLabel: (pathRaw) => String(pathRaw || ""),
    showInfoToast: jest.fn(),
    onOpenMedia: jest.fn(),
    onOpenFile: jest.fn(),
  })).toBe(false);
  expect(alertSpy).toHaveBeenCalledWith(
    "開けません",
    "data.json に対応する表示方法がありません。",
  );
});

test("shows a speak button for text files and passes fetched content to onSpeakText", async () => {
  fetchRunnerTextFileContentMock.mockResolvedValue({
    path: "docs/readme.md",
    content: "読み上げ対象のテキスト",
    totalBytes: 10,
    version: "v1",
  });
  const onSpeakText = jest.fn();
  const buttons = openContextMenuButtons({
    filePath: "docs/readme.md",
    onSpeakText,
  });
  const speakButton = buttons.find((button) => button.text === "読み上げ");
  expect(speakButton).toBeDefined();
  speakButton?.onPress?.();
  await flushPromises();
  expect(fetchRunnerTextFileContentMock).toHaveBeenCalledWith(expect.objectContaining({
    runnerUrl: "http://runner.test",
    runnerToken: "token",
    rootDir: "project",
    path: "docs/readme.md",
  }));
  expect(onSpeakText).toHaveBeenCalledWith("読み上げ対象のテキスト", {
    path: "docs/readme.md",
    name: "docs/readme.md",
  });
});

test("hides the speak button when onSpeakText is not provided", () => {
  const buttons = openContextMenuButtons({ filePath: "docs/readme.md" });
  expect(buttons.some((button) => button.text === "読み上げ")).toBe(false);
});

test("hides the speak button for non-text files", () => {
  const onSpeakText = jest.fn();
  const htmlButtons = openContextMenuButtons({
    filePath: "docs/report.html",
    onSpeakText,
  });
  expect(htmlButtons.some((button) => button.text === "読み上げ")).toBe(false);

  const shellButtons = openContextMenuButtons({
    filePath: "scripts/run.sh",
    onSpeakText,
  });
  expect(shellButtons.some((button) => button.text === "読み上げ")).toBe(false);

  const videoButtons = openContextMenuButtons({
    filePath: "videos/clip.mp4",
    onSpeakText,
  });
  expect(videoButtons.some((button) => button.text === "読み上げ")).toBe(false);
});

test("shows a toast instead of speaking when the file content is empty", async () => {
  fetchRunnerTextFileContentMock.mockResolvedValue({
    path: "docs/empty.txt",
    content: "   \n",
    totalBytes: 4,
    version: "v1",
  });
  const onSpeakText = jest.fn();
  const showInfoToast = jest.fn();
  const buttons = openContextMenuButtons({
    filePath: "docs/empty.txt",
    onSpeakText,
    showInfoToast,
  });
  const speakButton = buttons.find((button) => button.text === "読み上げ");
  speakButton?.onPress?.();
  await flushPromises();
  expect(onSpeakText).not.toHaveBeenCalled();
  expect(showInfoToast).toHaveBeenCalledWith("読み上げるテキストがありません: docs/empty.txt");
});

test("shows an alert when fetching the file content for speech fails", async () => {
  fetchRunnerTextFileContentMock.mockRejectedValue(new Error("HTTP 500"));
  const onSpeakText = jest.fn();
  const buttons = openContextMenuButtons({
    filePath: "docs/readme.md",
    onSpeakText,
  });
  const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const speakButton = buttons.find((button) => button.text === "読み上げ");
  speakButton?.onPress?.();
  await flushPromises();
  expect(onSpeakText).not.toHaveBeenCalled();
  expect(alertSpy).toHaveBeenCalledWith("読み上げ失敗", "HTTP 500");
});

test("keeps existing menu items for media files", () => {
  const onOpenFile = jest.fn();
  const videoButtons = openContextMenuButtons({
    filePath: "videos/clip.mp4",
    onOpenFile,
  });
  expect(videoButtons.some((button) => button.text === "再生")).toBe(true);
  expect(videoButtons.some((button) => button.text === "開く")).toBe(false);
});

test.each(["sh", "comman", "command", "COMMAND"])("offers execution for .%s scripts", (extension) => {
  const shellButtons = openContextMenuButtons({
    filePath: `scripts/run.${extension}`,
    onOpenFile: jest.fn(),
  });
  expect(shellButtons.some((button) => button.text === "実行する")).toBe(true);
  expect(shellButtons.some((button) => button.text === "ファイル内容をコピー")).toBe(true);
  expect(shellButtons.some((button) => button.text === "開く")).toBe(false);
});

test("appends the caller's Skia board action to the existing file menu", () => {
  const addFile = jest.fn();
  const buttons = openContextMenuButtons({
    filePath: "docs/readme.md",
    skiaBoard: { hasFile: () => false, addFile },
  });

  buttons.find((button) => button.text === "Skiaボードへ追加")?.onPress?.();
  expect(addFile).toHaveBeenCalledWith({
    rootDir: "project",
    path: "docs/readme.md",
    name: "docs/readme.md",
  });
});

test("passes the same external absolute location to open and Skia board actions", () => {
  const onOpenFile = jest.fn();
  const hasFile = jest.fn(() => false);
  const addFile = jest.fn();
  const buttons = openContextMenuButtons({
    filePath: "/external/tasks/today.checklist",
    rootDir: "/workspace",
    onOpenFile,
    skiaBoard: { hasFile, addFile },
  });

  buttons.find((button) => button.text === "開く")?.onPress?.();
  buttons.find((button) => button.text === "Skiaボードへ追加")?.onPress?.();
  expect(onOpenFile).toHaveBeenCalledWith(expect.objectContaining({
    kind: "checklist",
    path: "/external/tasks/today.checklist",
    name: "/external/tasks/today.checklist",
    rootDirectory: "/external/tasks",
  }));
  expect(hasFile).toHaveBeenCalledWith(
    "/external/tasks",
    "/external/tasks/today.checklist",
  );
  expect(addFile).toHaveBeenCalledWith({
    rootDir: "/external/tasks",
    path: "/external/tasks/today.checklist",
    name: "/external/tasks/today.checklist",
  });
});


test.each(["/external/note.md", "/external/today.checklist"])(
  "carries the shared menu and safe mutation target into an opened %s",
  async (path) => {
    const onOpenFile = jest.fn();
    const onRequestEdit = jest.fn();
    const onRequestDelete = jest.fn();
    const onRequestRename = jest.fn();
    const onRenameFile = jest.fn();
    const hasFile = jest.fn(() => true);
    const removeFile = jest.fn();
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    openRunnerFile({
      filePathRaw: path,
      runnerUrl: "http://runner.test",
      runnerToken: "token",
      rootDir: "/workspace",
      getPathLabel: String,
      showInfoToast: jest.fn(),
      allowMutate: true,
      onOpenFile,
      onRequestEdit,
      onRequestRename,
      onRequestDelete,
      onRenameFile,
      skiaBoard: { hasFile, removeFile },
    });
    const target = (onOpenFile.mock.calls[0] || onRequestEdit.mock.calls[0])[0];
    expect(target.renameFile).toBe(onRenameFile);
    expect(target.deleteFile).toBe(onRequestDelete);
    const nestedRename = jest.fn();
    const nestedDelete = jest.fn();
    target.openContextMenu({ onRequestRename: nestedRename, onRequestDelete: nestedDelete });
    const buttons = alert.mock.calls[0][2] || [];
    expect(alert.mock.calls[0].slice(0, 2)).toEqual([path, path]);
    expect(buttons.some((button) => button.text === "開く")).toBe(false);
    buttons.find((button) => button.text === "名前を変更")?.onPress?.();
    expect(nestedRename).toHaveBeenCalledWith({ path, name: path, rootDirectory: "/external" });
    expect(onRequestRename).not.toHaveBeenCalled();
    buttons.find((button) => button.text === "削除")?.onPress?.();
    expect(nestedDelete).not.toHaveBeenCalled();
    alert.mock.calls[1][2]?.find((button) => button.text === "削除")?.onPress?.();
    expect(nestedDelete).toHaveBeenCalledWith({ path, name: path, rootDirectory: "/external" });
    expect(onRequestDelete).not.toHaveBeenCalled();
    buttons.find((button) => button.text === "Skiaボードから除外")?.onPress?.();
    expect(removeFile).toHaveBeenCalledWith("/external", path);
    fetchRunnerTextFileContentMock.mockResolvedValue({ content: "body" });
    buttons.find((button) => button.text === "ファイル内容をコピー")?.onPress?.();
    await flushPromises();
    expect(fetchRunnerTextFileContentMock).toHaveBeenCalledWith(expect.objectContaining({
      rootDir: "/external", path,
    }));
  },
);

test("read-only viewer targets carry a menu without mutation operations", () => {
  const target = createRunnerFileTarget({
    filePathRaw: "docs/report.html",
    rootDir: "/workspace",
    runnerUrl: "http://runner.test",
    runnerToken: "token",
    getPathLabel: String,
    showInfoToast: jest.fn(),
    allowMutate: false,
    onRenameFile: jest.fn(),
    onRequestDelete: jest.fn(),
  });
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  target.openContextMenu?.({ onRequestRename: jest.fn(), onRequestDelete: jest.fn() });
  expect(target.renameFile).toBeUndefined();
  expect(target.deleteFile).toBeUndefined();
  expect(alert.mock.calls[0][2]?.map((button) => button.text)).toEqual([
    "相対パスをコピー", "ファイル内容をコピー", "キャンセル",
  ]);
});


test.each(["wav", "mp3", "m4a", "aac", "flac", "ogg", "opus", "aif", "aiff", "caf"])("opens %s audio through the shared authenticated media path", (extension) => {
  const filePath = `/work/other/日本語.${extension.toUpperCase()}`;
  expect(getRunnerFileOpenKind(filePath)).toBe("audio");
  expect(getRunnerMediaKind(filePath)).toBe("audio");
  const onOpenMedia = jest.fn();
  expect(openRunnerFile({
    filePathRaw: filePath,
    runnerUrl: "https://runner.test",
    runnerToken: "token",
    rootDir: "/work/current",
    getPathLabel: String,
    showInfoToast: jest.fn(),
    onOpenMedia,
  })).toBe(true);
  const media = onOpenMedia.mock.calls[0][0];
  expect(media).toMatchObject({ kind: "audio", path: filePath, runnerToken: "token" });
  const url = new URL(media.url);
  expect(url.pathname).toBe("/files/media");
  expect(url.searchParams.get("path")).toBe(filePath);
  expect(url.searchParams.get("rootDir")).toBe("/work/other");
  expect(url.searchParams.has("token")).toBe(false);
  const labels = openContextMenuButtons({ filePath }).map((button) => button.text);
  expect(labels).toContain("再生");
  expect(labels).not.toContain("ファイル内容をコピー");
});


test("selects a viewer by extension without trimming absolute target identity", () => {
  const path = String.raw`/external/project /memo\copy.md `;
  const onRequestEdit = jest.fn();
  expect(getRunnerFileOpenKind(path)).toBe("text");
  expect(openRunnerFile({ filePathRaw: path, fileNameRaw: "memo.md ", rootDir: "/external/project ",
    runnerUrl: "http://runner.test", runnerToken: "token", allowMutate: true,
    onRequestEdit, getPathLabel: String, showInfoToast: jest.fn(),
  })).toBe(true);
  expect(onRequestEdit).toHaveBeenCalledWith(expect.objectContaining({ path, name: "memo.md ", rootDirectory: "/external/project " }));
});

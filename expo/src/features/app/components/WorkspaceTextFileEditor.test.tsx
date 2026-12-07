import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { Alert, Appearance, Platform } from "react-native";

import { createRunnerFileTarget } from "../utils/runnerFileContextMenu";
import { WorkspaceTextFileEditor } from "./WorkspaceTextFileEditor";
import { VisualThemeProvider } from "../theme/VisualThemeContext";
import { TEXT_FILE_COLOR_SCHEME_FIELD } from "../utils/persistedSettingsFile";

const mockReadPersistedSettingsField = jest.fn();
const mockMutatePersistedSettings = jest.fn();
let mockSettings: Record<string, unknown> = {};

jest.mock("../utils/persistedSettingsFile", () => ({
  ...jest.requireActual("../utils/persistedSettingsFile"),
  readPersistedSettingsField: (...args: unknown[]) => mockReadPersistedSettingsField(...args),
  mutatePersistedSettings: (...args: unknown[]) => mockMutatePersistedSettings(...args),
}));

const mockFetchRunnerTextFileContent = jest.fn();
async function editLoadedMarkdown(view: Awaited<ReturnType<typeof render>>) {
  await waitFor(() => expect(view.getByTestId("markdown-preview")).toBeTruthy());
  expect(view.queryByTestId("workspace-text-file-editor-input")).toBeNull();
  await fireEvent.press(view.getByLabelText("編集モードに戻る"));
}

const platformOSDescriptor = Object.getOwnPropertyDescriptor(Platform, "OS");

jest.mock("@expo/vector-icons", () => {
  const React = require("react");
  const { Text } = require("react-native");
  return { Ionicons: ({ name }: { name: string }) => React.createElement(Text, null, name) };
});

jest.mock("../utils/runnerFileContent", () => ({
  fetchRunnerTextFileContent: (...args: unknown[]) => mockFetchRunnerTextFileContent(...args),
}));

jest.mock("./MarkdownText", () => {
  const React = require("react");
  const { Text } = require("react-native");
  const { useVisualTheme } = require("../theme/VisualThemeContext");
  return {
    MarkdownText: ({ content }: { content: string }) => (
      React.createElement(Text, { testID: "markdown-preview", accessibilityLabel: useVisualTheme().theme.colorScheme }, content)
    ),
  };
});

beforeEach(() => {
  mockFetchRunnerTextFileContent.mockReset();
  mockSettings = {};
  mockReadPersistedSettingsField.mockReset().mockImplementation(async (field: string) => mockSettings[field]);
  mockMutatePersistedSettings.mockReset().mockImplementation(async (mutate: (current: Record<string, unknown>) => Record<string, unknown>) => {
    mockSettings = mutate(mockSettings);
  });
});

afterEach(() => {
  if (platformOSDescriptor) Object.defineProperty(Platform, "OS", platformOSDescriptor);
  jest.restoreAllMocks();
});

test("saves with the version returned when the file was opened", async () => {
  Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
  mockFetchRunnerTextFileContent.mockResolvedValue({
    path: "project/note.md",
    content: "before",
    totalBytes: 6,
    version: "opened-version",
  });
  const onSave = jest.fn().mockResolvedValue({
    ok: true,
    path: "project/note.md",
    version: "saved-version",
  });
  const onClose = jest.fn();
  const view = await render(
    <WorkspaceTextFileEditor
      target={{ path: "project/note.md", name: "note.md" }}
      runnerUrl="http://runner.test"
      runnerToken="token"
      rootDirectory="project"
      onClose={onClose}
      onSave={onSave}
    />
  );

  await editLoadedMarkdown(view);
  const editor = view.getByTestId("workspace-text-file-editor-input");
  await waitFor(() => expect(editor.props.value).toBe("before"));
  await fireEvent.changeText(editor, "after");
  await fireEvent.press(view.getByLabelText("保存"));

  await waitFor(() => expect(onSave).toHaveBeenCalledWith(
    { path: "project/note.md", name: "note.md" },
    "after",
    "opened-version"
  ));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
});

test("starts a fresh macOS draft after loading a different target", async () => {
  Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
  mockFetchRunnerTextFileContent
    .mockResolvedValueOnce({
      path: "first.md",
      content: "first content",
      totalBytes: 13,
      version: "first-version",
    })
    .mockResolvedValueOnce({
      path: "second.md",
      content: "second content",
      totalBytes: 14,
      version: "second-version",
    });
  const props = {
    runnerUrl: "http://runner.test",
    runnerToken: "token",
    rootDirectory: "/workspace",
    onClose: jest.fn(),
    onSave: jest.fn(),
  };
  const view = await render(
    <WorkspaceTextFileEditor
      {...props}
      target={{ path: "first.md", name: "first.md" }}
    />
  );

  await editLoadedMarkdown(view);
  expect(view.getByTestId("workspace-text-file-editor-input").props.value).toBe("first content");
  await fireEvent.changeText(
    view.getByTestId("workspace-text-file-editor-input"),
    "edited first content"
  );

  await view.rerender(
    <WorkspaceTextFileEditor
      {...props}
      target={{ path: "second.md", name: "second.md" }}
    />
  );

  await editLoadedMarkdown(view);
  expect(view.getByTestId("workspace-text-file-editor-input").props.value).toBe("second content");
});

test("treats the current macOS draft as unsaved when closing", async () => {
  Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
  mockFetchRunnerTextFileContent.mockResolvedValue({
    path: "note.md",
    content: "before",
    totalBytes: 6,
    version: "opened-version",
  });
  const alert = jest.spyOn(Alert, "alert").mockImplementation(jest.fn());
  const onClose = jest.fn();
  const view = await render(
    <WorkspaceTextFileEditor
      target={{ path: "note.md", name: "note.md" }}
      runnerUrl="http://runner.test"
      runnerToken="token"
      rootDirectory="/workspace"
      onClose={onClose}
      onSave={jest.fn()}
    />
  );

  await editLoadedMarkdown(view);
  expect(view.getByTestId("workspace-text-file-editor-input").props.value).toBe("before");
  await fireEvent.changeText(view.getByTestId("workspace-text-file-editor-input"), "after");
  await fireEvent.press(view.getByLabelText("ファイルビューアーを閉じる"));

  expect(alert).toHaveBeenCalledWith(
    "変更を破棄しますか？",
    "保存していない変更があります。",
    expect.any(Array)
  );
  expect(onClose).not.toHaveBeenCalled();
});

test.each(["/external/note.md", String.raw`/external/project /note\copy.md `])("opens Markdown %s in preview and preserves edits across mode switches", async (targetPath) => {
  Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
  mockFetchRunnerTextFileContent.mockResolvedValue({
    path: targetPath,
    content: "# Before",
    totalBytes: 8,
    version: "opened-version",
  });
  const view = await render(
    <WorkspaceTextFileEditor
      target={{
        path: targetPath,
        name: "note.md",
        rootDirectory: "/external",
      }}
      runnerUrl="http://runner.test"
      runnerToken="token"
      rootDirectory="/workspace"
      onClose={jest.fn()}
      onSave={jest.fn()}
    />
  );

  await editLoadedMarkdown(view);
  const editor = view.getByTestId("workspace-text-file-editor-input");
  await waitFor(() => expect(editor.props.value).toBe("# Before"));
  expect(mockFetchRunnerTextFileContent).toHaveBeenCalledWith(expect.objectContaining({
    rootDir: "/external",
    path: targetPath,
  }));

  await fireEvent.changeText(editor, "# After");
  await fireEvent.press(view.getByLabelText("プレビューを表示"));

  expect(view.getByTestId("markdown-preview").props.children).toBe("# After");
  expect(view.getByLabelText("保存")).toBeTruthy();
  await fireEvent.press(view.getByLabelText("編集モードに戻る"));
  expect(view.getByTestId("workspace-text-file-editor-input").props.value).toBe("# After");
});

test("previews txt files as selectable plain text", async () => {
  mockFetchRunnerTextFileContent.mockResolvedValue({
    path: "notes.txt",
    content: "# Plain text",
    totalBytes: 12,
    version: "opened-version",
  });
  const view = await render(
    <WorkspaceTextFileEditor
      target={{ path: "notes.txt", name: "notes.txt" }}
      runnerUrl="http://runner.test"
      runnerToken="token"
      rootDirectory="/workspace"
      onClose={jest.fn()}
      onSave={jest.fn()}
    />
  );

  await waitFor(() => expect(
    view.getByTestId("workspace-text-file-editor-input").props.value
  ).toBe("# Plain text"));
  await fireEvent.press(view.getByLabelText("プレビューを表示"));

  expect(view.getByText("# Plain text").props.selectable).toBe(true);
  expect(view.queryByTestId("markdown-preview")).toBeNull();
});


jest.mock("../keyboardController", () => ({
  KeyboardAvoidingView: require("react-native").KeyboardAvoidingView,
}));


test("keeps a macOS draft while blocking rename and delete, and exposes file operations in preview", async () => {
  Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
  mockFetchRunnerTextFileContent.mockResolvedValue({ content: "before", version: "v1" });
  const renameFile = jest.fn();
  const deleteFile = jest.fn();
  const target = createRunnerFileTarget({
    filePathRaw: "docs/note.md", fileNameRaw: "note.md",
    runnerUrl: "http://runner.test", runnerToken: "token", rootDir: "/external",
    getPathLabel: String, showInfoToast: jest.fn(), allowMutate: true,
    onRequestRename: jest.fn(), onRenameFile: renameFile, onRequestDelete: deleteFile,
  });
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const onClose = jest.fn();
  const view = await render(
    <WorkspaceTextFileEditor target={target} runnerUrl="http://runner.test" runnerToken="token"
      rootDirectory="/workspace" onClose={onClose} onSave={jest.fn()} />,
  );
  await editLoadedMarkdown(view);
  expect(view.getByTestId("workspace-text-file-editor-input").props.value).toBe("before");
  expect(view.queryByText("docs/note.md")).toBeNull();
  await fireEvent.changeText(view.getByTestId("workspace-text-file-editor-input"), "draft");
  await fireEvent.press(view.getByLabelText("プレビューを表示"));
  await fireEvent.press(view.getByLabelText("ファイルの操作メニューを開く"));
  const buttons = alert.mock.calls[0][2] || [];
  expect(alert.mock.calls[0][1]).toBe("docs/note.md");
  expect(buttons.some((button) => button.text === "開く")).toBe(false);
  buttons.find((button) => button.text === "名前を変更")?.onPress?.();
  expect(alert).toHaveBeenLastCalledWith("変更を保存してください", expect.any(String));
  buttons.find((button) => button.text === "削除")?.onPress?.();
  const confirmation = alert.mock.calls.at(-1)?.[2] || [];
  confirmation.find((button) => button.text === "削除")?.onPress?.();
  expect(deleteFile).not.toHaveBeenCalled();
  expect(renameFile).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  await fireEvent.press(view.getByLabelText("編集モードに戻る"));
  expect(view.getByTestId("workspace-text-file-editor-input").props.value).toBe("draft");
});

test("reopens the same Markdown file in preview", async () => {
  mockFetchRunnerTextFileContent.mockResolvedValue({ content: "# Note", version: "v1" });
  const props = {
    runnerUrl: "http://runner.test", runnerToken: "token", rootDirectory: "/workspace",
    onClose: jest.fn(), onSave: jest.fn(),
  };
  const target = { path: "note.md", name: "note.md" };
  const view = await render(<WorkspaceTextFileEditor {...props} target={target} />);
  await editLoadedMarkdown(view);
  await view.rerender(<WorkspaceTextFileEditor {...props} target={null} />);
  await view.rerender(<WorkspaceTextFileEditor {...props} target={target} />);
  await waitFor(() => expect(view.getByTestId("markdown-preview").props.children).toBe("# Note"));
  expect(view.queryByTestId("workspace-text-file-editor-input")).toBeNull();
});

test("persists the viewer color scheme and restores it without changing the app theme or draft", async () => {
  mockFetchRunnerTextFileContent.mockResolvedValue({ content: "# Note", version: "v1" });
  const selectAppTheme = jest.fn();
  const appearance = jest.spyOn(Appearance, "setColorScheme");
  const editor = (
    <VisualThemeProvider themeId="cyberpunk" onSelectTheme={selectAppTheme}>
      <WorkspaceTextFileEditor target={{ path: "note.md", name: "note.md" }} runnerUrl="http://runner.test"
        runnerToken="token" rootDirectory="/workspace" onClose={jest.fn()} onSave={jest.fn()} />
    </VisualThemeProvider>
  );
  const view = await render(editor);
  await editLoadedMarkdown(view);
  await fireEvent.changeText(view.getByTestId("workspace-text-file-editor-input"), "edited");
  const toggle = view.getByRole("switch", { name: "ダークモード" });
  expect(toggle.props.accessibilityState.checked).toBe(true);
  appearance.mockClear();
  await fireEvent.press(toggle);
  await waitFor(() => expect(mockSettings[TEXT_FILE_COLOR_SCHEME_FIELD]).toBe("light"));
  expect(view.getByRole("switch", { name: "ダークモード" }).props.accessibilityState.checked).toBe(false);
  expect(view.getByTestId("workspace-text-file-editor-input").props.value).toBe("edited");
  expect(selectAppTheme).not.toHaveBeenCalled();
  expect(appearance).not.toHaveBeenCalled();
  await view.unmount();
  const restored = await render(editor);
  await waitFor(() => expect(restored.getByTestId("markdown-preview")).toBeTruthy());
  expect(restored.getByRole("switch", { name: "ダークモード" }).props.accessibilityState.checked).toBe(false);
  expect(restored.getByTestId("markdown-preview").props.accessibilityLabel).toBe("light");
  await fireEvent.press(restored.getByRole("switch", { name: "ダークモード" }));
  await waitFor(() => expect(mockSettings[TEXT_FILE_COLOR_SCHEME_FIELD]).toBe("dark"));
});

test("waits for the persisted color scheme before opening the viewer", async () => {
  let resolveRead!: (value: unknown) => void;
  mockReadPersistedSettingsField.mockImplementation(() => new Promise((resolve) => { resolveRead = resolve; }));
  mockFetchRunnerTextFileContent.mockResolvedValue({ content: "# Note", version: "v1" });
  const view = await render(
    <WorkspaceTextFileEditor target={{ path: "note.md", name: "note.md" }} runnerUrl="http://runner.test"
      runnerToken="token" rootDirectory="/workspace" onClose={jest.fn()} onSave={jest.fn()} />,
  );
  expect(view.queryByTestId("markdown-preview")).toBeNull();
  await act(async () => { resolveRead("dark"); });
  await waitFor(() => expect(view.getByTestId("markdown-preview")).toBeTruthy());
  expect(view.getByRole("switch", { name: "ダークモード" }).props.accessibilityState.checked).toBe(true);
});

test("reverts the color scheme and reports a failed preference save", async () => {
  mockFetchRunnerTextFileContent.mockResolvedValue({ content: "# Note", version: "v1" });
  mockMutatePersistedSettings.mockRejectedValue(new Error("disk unavailable"));
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const view = await render(
    <WorkspaceTextFileEditor target={{ path: "note.md", name: "note.md" }} runnerUrl="http://runner.test"
      runnerToken="token" rootDirectory="/workspace" onClose={jest.fn()} onSave={jest.fn()} />,
  );
  await waitFor(() => expect(view.getByTestId("markdown-preview")).toBeTruthy());
  await fireEvent.press(view.getByRole("switch", { name: "ダークモード" }));
  await waitFor(() => expect(alert).toHaveBeenCalledWith("表示設定を保存できませんでした", expect.any(String)));
  expect(view.getByRole("switch", { name: "ダークモード" }).props.accessibilityState.checked).toBe(false);
});

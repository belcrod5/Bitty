import { act, render } from "@testing-library/react-native";
import { VISUAL_THEMES, type VisualThemeId } from "../theme/visualThemes";
import { MarkdownText } from "./MarkdownText";

let mockThemeId: VisualThemeId = "standard";
let mockMarkdownProps: Record<string, any> = {};
let mockImageViewerProps: Record<string, any> | null = null;
let mockAllMarkdownProps: Record<string, any>[] = [];

jest.mock("react-native-enriched-markdown", () => ({
  EnrichedMarkdownText: (props: Record<string, any>) => {
    mockMarkdownProps = props;
    mockAllMarkdownProps.push(props);
    return null;
  },
}));
jest.mock("./ImageViewer", () => ({ ImageViewer: (props: Record<string, any>) => {
  mockImageViewerProps = props;
  return null;
} }));
jest.mock("./MermaidCodeBlock", () => ({ MermaidCodeBlock: () => null }));
jest.mock("../styles", () => ({
  useAppStyles: () => ({ markdownRoot: {}, markdownRootAssistant: { width: "100%" }, markdownRootUser: {} }),
}));
jest.mock("../theme/VisualThemeContext", () => ({
  useVisualTheme: () => ({ theme: require("../theme/visualThemes").VISUAL_THEMES[mockThemeId] }),
}));

describe("MarkdownText theme colors", () => {
  it("lets the task panel use native content width without changing the default assistant width", async () => {
    const { rerender } = await render(<MarkdownText content="- [ ] 確認" tone="assistant" textStyle={{}} />);
    expect(mockMarkdownProps.containerStyle.width).toBe("100%");
    await rerender(<MarkdownText content="- [ ] 確認" tone="assistant" textStyle={{}}
      containerStyle={{ width: "auto", alignSelf: "flex-start" }} />);
    expect(mockMarkdownProps.containerStyle).toMatchObject({ width: "auto", alignSelf: "flex-start" });
  });

  it.each(["standard", "cyberpunk"] as const)("sets themed colors for %s markdown blocks", async (themeId) => {
    mockThemeId = themeId;
    const theme = VISUAL_THEMES[themeId];
    await render(<MarkdownText content="hello" tone="assistant"
      textStyle={{ color: theme.colors.textPrimary }} />);
    const style = mockMarkdownProps.markdownStyle;
    expect(style.table.headerTextColor).toBe(theme.colors.textPrimary);
    expect(style.table.rowEvenBackgroundColor).toBe(theme.colors.surfaceSubtle);
    expect(style.table.rowOddBackgroundColor).toBe(theme.colors.surfaceRaised);
    expect(style.blockquote.backgroundColor).toBe(theme.colors.surfaceSubtle);
    expect(style.taskList.checkedTextColor).toBe(theme.colors.textPrimary);
    expect(style.list.bulletColor).toBe(theme.colors.textPrimary);
    expect(style.spoiler.color).toBe(theme.colors.textMuted);
    expect(style.math.color).toBe(theme.colors.textPrimary);
    expect(style.math.backgroundColor).toBe(theme.colors.surfaceRaised);
  });

  it.each(["standard", "cyberpunk"] as const)("keeps %s user blocks readable", async (themeId) => {
    mockThemeId = themeId;
    const theme = VISUAL_THEMES[themeId];
    await render(<MarkdownText content="hello" tone="user"
      textStyle={{ color: theme.colors.textPrimary }} />);
    const style = mockMarkdownProps.markdownStyle;
    expect(style.code.color).toBe(theme.colors.textPrimary);
    expect(style.link.color).toBe(theme.colors.accentStrong);
    expect(style.code.backgroundColor).toBe(theme.colors.userCodeSurface);
    expect(style.codeBlock.color).toBe(theme.colors.textPrimary);
    expect(style.codeBlock.backgroundColor).toBe(theme.colors.userCodeBlockSurface);
    expect(style.table.color).toBe(theme.colors.textPrimary);
    expect(style.table.headerTextColor).toBe(theme.colors.textPrimary);
    expect(style.table.rowEvenBackgroundColor).toBe(theme.colors.userCodeSurface);
    expect(style.blockquote.color).toBe(theme.colors.textPrimary);
    expect(style.math.color).toBe(theme.colors.textPrimary);
    expect(style.blockquote.backgroundColor).toBe(theme.colors.userCodeSurface);
    expect(style.strong.color).toBeUndefined();
  });
});

describe("Markdown image sources", () => {
  it("passes original reference Markdown and the generic resolver to the native renderer", async () => {
    const content = "![画面][screen]\n\n[screen]: /private/tmp/screen.jpg\n\n```md\n![example](/ignore.jpg)\n```";
    const resolveImageSource = jest.fn();
    await render(<MarkdownText content={content} tone="assistant" textStyle={{}}
      resolveImageSource={resolveImageSource} />);
    expect(mockMarkdownProps.markdown).toBe(content);
    expect(mockMarkdownProps.resolveImageSource).toBe(resolveImageSource);
    expect(mockMarkdownProps.selectable).toBe(true);
    expect(resolveImageSource).not.toHaveBeenCalled();
  });

  it("passes the same resolver to native Markdown segments around Mermaid", async () => {
    mockAllMarkdownProps = [];
    const resolveImageSource = jest.fn();
    await render(<MarkdownText content={"![a](/tmp/a.jpg)\n\n```mermaid\ngraph TD; A-->B\n```\n\n![b](/tmp/b.jpg)"}
      tone="assistant" textStyle={{}} resolveImageSource={resolveImageSource} />);
    expect(mockAllMarkdownProps).toHaveLength(2);
    for (const props of mockAllMarkdownProps) {
      expect(props.resolveImageSource).toBe(resolveImageSource);
      expect(props.selectable).toBe(true);
    }
  });
});

describe("Markdown image popup", () => {
  beforeEach(() => { mockImageViewerProps = null; });

  const path = "/tmp/写真/変更後.png";
  it.each([
    ["standalone", `![変更後](<${path}>)`],
    ["table", `| 左 | 右 |\n|---|---|\n| ![変更前](/tmp/before.jpg) | ![変更後](${path}) |`],
  ])("opens the tapped %s image with the authenticated source and closes it", async (_, content) => {
    const source = { uri: "https://runner.test/image", headers: { authorization: "Bearer secret" } };
    const resolver = jest.fn(() => source);
    await render(<MarkdownText content={content} tone="assistant" textStyle={{}} resolveImageSource={resolver} />);
    expect(mockMarkdownProps.markdown).toBe(content);
    expect(mockImageViewerProps).toBeNull();
    await act(() => mockMarkdownProps.onImagePress({ url: path }));
    expect(resolver).toHaveBeenCalledWith(path);
    expect(mockImageViewerProps!.source).toBe(source);
    const close = mockImageViewerProps!.onRequestClose;
    mockImageViewerProps = null;
    await act(() => close());
    expect(mockImageViewerProps).toBeNull();
  });

  it("opens remote images without invoking the file-link menu", async () => {
    const onLocalFileLinkPress = jest.fn();
    const url = "https://images.test/image.png";
    await render(<MarkdownText content={`![image](${url})`} tone="user" textStyle={{}} onLocalFileLinkPress={onLocalFileLinkPress} />);
    await act(() => mockMarkdownProps.onImagePress({ url }));
    expect(mockImageViewerProps!.source).toEqual({ uri: url });
    expect(onLocalFileLinkPress).not.toHaveBeenCalled();
  });

  it("respects rejected sources and uses the latest resolver after credentials change", async () => {
    const url = "/tmp/image.png";
    const view = await render(<MarkdownText content={`![image](${url})`} tone="assistant" textStyle={{}} resolveImageSource={() => null} />);
    await act(() => mockMarkdownProps.onImagePress({ url }));
    expect(mockImageViewerProps).toBeNull();
    const source = { uri: "https://new-runner.test/image", headers: { authorization: "Bearer new" } };
    await view.rerender(<MarkdownText content={`![image](${url})`} tone="assistant" textStyle={{}} resolveImageSource={() => source} />);
    await act(() => mockMarkdownProps.onImagePress({ url }));
    expect(mockImageViewerProps!.source).toEqual(source);
  });

  it("opens images in every Markdown segment around Mermaid", async () => {
    mockAllMarkdownProps = [];
    await render(<MarkdownText content={"![a](https://images.test/a.png)\n\n```mermaid\ngraph TD; A-->B\n```\n\n![b](https://images.test/b.png)"}
      tone="assistant" textStyle={{}} />);
    const segments = [...mockAllMarkdownProps];
    expect(segments).toHaveLength(2);
    for (const [index, props] of segments.entries()) {
      const url = `https://images.test/${index}.png`;
      await act(() => props.onImagePress({ url }));
      expect(mockImageViewerProps!.source).toEqual({ uri: url });
    }
  });
});

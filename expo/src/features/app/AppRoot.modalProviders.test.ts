import { readFileSync } from "node:fs";
import ts from "typescript";

const source = ts.createSourceFile("AppRoot.tsx", readFileSync(`${__dirname}/AppRoot.tsx`, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const hosts: ts.JsxElement[] = [];
function visit(node: ts.Node) {
  if (ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === "AppModalHost") hosts.push(node);
  ts.forEachChild(node, visit);
}
visit(source);

test("the shared modal host retains global providers and covers the drawer and overlay siblings", () => {
  expect(hosts).toHaveLength(1);
  const host = hosts[0];
  const ancestors: string[] = [];
  for (let parent = host.parent; parent; parent = parent.parent) {
    if (ts.isJsxElement(parent)) ancestors.push(parent.openingElement.tagName.getText(source));
  }
  expect(ancestors).toEqual(expect.arrayContaining([
    "GestureHandlerRootView", "RunnerWebSocketProvider", "AppProviders", "KeyboardProvider",
  ]));
  const descendants: string[] = [];
  function collect(node: ts.Node) {
    if (ts.isJsxElement(node)) descendants.push(node.openingElement.tagName.getText(source));
    if (ts.isJsxSelfClosingElement(node)) descendants.push(node.tagName.getText(source));
    ts.forEachChild(node, collect);
  }
  collect(host);
  expect(descendants).toEqual(expect.arrayContaining([
    "AppDrawerLayout", "DrawerSessionPopupHost", "WidgetSnapshotPublisher", "PushNotificationRegistrar",
  ]));
});

test("chat and popup notifications use the shared foreground on every verified screen", () => {
  const foreground = hosts[0].openingElement.attributes.properties.find((attribute) =>
    ts.isJsxAttribute(attribute) && attribute.name.getText(source) === "foreground") as ts.JsxAttribute;
  const expression = (foreground.initializer as ts.JsxExpression).expression!;
  let toast: ts.ConditionalExpression | undefined;
  let keyboard: ts.JsxOpeningElement | undefined;
  function visitForeground(node: ts.Node) {
    if (ts.isConditionalExpression(node) && node.condition.getText(source).includes("runnerSessionVerified")
      && node.condition.getText(source).includes("chatBottomToast")) toast = node;
    if (ts.isJsxOpeningElement(node) && node.tagName.getText(source) === "KeyboardAvoidingView") keyboard = node;
    ts.forEachChild(node, visitForeground);
  }
  visitForeground(expression);
  expect(toast).toBeDefined();
  const visible = new Function("runnerSessionVerified", "activeScreen", "chatBottomToast", `return Boolean(${toast!.condition.getText(source)});`);
  for (const screen of ["computer", "skia_board", "settings"]) {
    expect(visible(true, screen, { role: "assistant", text: "画像の取り込みに失敗しました" })).toBe(true);
    expect(visible(false, screen, { role: "assistant", text: "画像の取り込みに失敗しました" })).toBe(false);
    expect(visible(true, screen, null)).toBe(false);
  }
  // The foreground is outside the editor's keyboard container, so it must
  // avoid the iOS keyboard itself without shifting a macOS overlay.
  expect(keyboard).toBeDefined();
  const attributes = keyboard!.attributes.properties.filter(ts.isJsxAttribute);
  const enabled = attributes.find((attribute) => attribute.name.getText(source) === "enabled")!;
  const enabledExpression = (enabled.initializer as ts.JsxExpression).expression!;
  const avoidsKeyboard = new Function("Platform", `return ${enabledExpression.getText(source)};`);
  expect(avoidsKeyboard({ OS: "ios" })).toBe(true);
  expect(avoidsKeyboard({ OS: "macos" })).toBe(false);
  expect(attributes.find((attribute) => attribute.name.getText(source) === "pointerEvents")?.initializer?.getText(source)).toBe('"none"');
  expect(readFileSync(`${__dirname}/screens/ChatScreen.tsx`, "utf8")).not.toContain("chatBottomToast");
});

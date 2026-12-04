const input = document.getElementById("browser-id"), status = document.getElementById("status");
async function refresh() {
  try {
    const result = await chrome.runtime.sendMessage({ type: "browserIdentity" });
    const browserId = result?.browserId || "";
    if (input.value !== browserId) input.value = browserId;
    status.textContent = input.value ? "接続IDを選択してコピーできます。" : "未接続です。RunnerとChromeの起動・拡張の設定を確認してください。";
  } catch {
    input.value = "";
    status.textContent = "拡張を再読み込みし、もう一度開いてください。";
  }
}
input.addEventListener("click", () => input.select());
void refresh();
setInterval(refresh, 1000);

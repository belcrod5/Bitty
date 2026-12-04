const profile = document.getElementById("profile-id"), input = document.getElementById("browser-id"), status = document.getElementById("status");
async function refresh() {
  try {
    const result = await chrome.runtime.sendMessage({ type: "browserIdentity" });
    const profileId = result?.profileId || "", browserId = result?.browserId || "";
    if (profile.value !== profileId) profile.value = profileId;
    if (input.value !== browserId) input.value = browserId;
    status.textContent = result?.identityError ? "プロフィールIDの保存・読み込みに失敗しました。拡張を再読み込みしてください。" : browserId ? "接続中です。プロフィールIDを選択してコピーできます。" : "未接続です。RunnerとChromeの起動・拡張の設定を確認してください。";
  } catch {
    profile.value = ""; input.value = "";
    status.textContent = "拡張を再読み込みし、もう一度開いてください。";
  }
}
for (const field of [profile, input]) field.addEventListener("click", () => field.select());
void refresh();
setInterval(refresh, 1000);

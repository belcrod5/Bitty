import BittyRunnerTLS
import CallKit
import Contacts
import Foundation

actor AutomaticCallerLookup {
  static let shared = AutomaticCallerLookup()
  private let manager = CXCallDirectoryManager.sharedInstance
  private let identifier = (Bundle.main.bundleIdentifier ?? "") + ".callerid"
  private let session = BittyRunnerTLS.shared().session(withDelegate: nil, queue: nil)
  private static let consentKey = "bitty.callerConsent"
  private let handledKey = "bitty.autoCallerHandledIDs"
  private var consent = UserDefaults.standard.data(forKey: consentKey).flatMap {
    try? JSONDecoder().decode(CallerConsent.self, from: $0)
  } ?? CallerConsent() {
    didSet { UserDefaults.standard.set(try? JSONEncoder().encode(consent), forKey: Self.consentKey) }
  }
  private var pending = 0
  private var message = ""
  private var lastResult = ""
  private var syncing = false
  private var editing = false
  private var reloading = false
  private var revision = 0

  private struct Failure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
  }
  private let unavailable = Failure("Runnerに接続できません。接続先とログイン状態を確認してください。")
  private let sourceChanged = Failure("接続先が変わりました。自動調査をオフにしてから、再度オンにしてください。")
  private let contactsRequired = Failure("iPhoneの設定でBittyに連絡先へのフルアクセスを許可してください。")
  private let directoryRequired = Failure("iPhoneの設定でBittyの着信識別を有効にしてください。")
  private let busy = Failure("着信識別を更新中です。少し待ってからお試しください。")

  func extensionStatus() async throws -> CXCallDirectoryManager.EnabledStatus {
    try await manager.enabledStatusForExtension(withIdentifier: identifier)
  }

  func status() throws -> [String: Any] {
    let entries = try CallerDirectoryEntry.load().reversed().map { entry in
      var item: [String: Any] = ["phone": entry.phone, "name": entry.label, "automatic": entry.automatic == true]
      if let date = entry.lookedUpAt { item["lookedUpAt"] = date }
      return item
    }
    let enabled = consent.source != nil
    let matches = enabled && consent.source == BittyRunnerConnection.load()?.sessionIdentity
    var error = enabled && !matches ? sourceChanged.localizedDescription : message
    if !consent.pendingStops.isEmpty {
      error += " Runnerの通話履歴の監視停止を確認できません。再接続時に再試行します。"
    }
    return ["enabled": enabled, "entries": entries, "error": error, "pending": matches ? pending : 0,
      "lastResult": matches ? lastResult : ""]
  }

  enum Change {
    case set(phone: String, name: String, expectedName: String?, renameOnly: Bool)
    case clear
    case remove(phone: String, name: String)
  }

  func update(_ change: Change) async throws {
    guard !editing, !reloading else { throw busy }
    editing = true
    revision += 1
    defer { editing = false }
    if case .clear = change { await disable() }
    let status = try await extensionStatus()
    let previous = try CallerDirectoryEntry.load()
    let entries: [CallerDirectoryEntry]
    switch change {
    case .set(let phone, let name, let expectedName, let renameOnly):
      guard renameOnly || status == .enabled else { throw directoryRequired }
      entries = try CallerDirectoryEntry.setting(phone: phone, name: name, expectedName: expectedName,
        renameOnly: renameOnly, in: previous)
    case .clear:
      entries = []
    case .remove(let phone, let name):
      entries = previous.filter { $0.phone != phone || $0.label != name }
      guard entries != previous else { return }
    }
    if status == .disabled {
      try CallerDirectoryEntry.save(entries)
    } else {
      guard status == .enabled else { throw directoryRequired }
      try await replace(previous, with: entries)
    }
    lastResult = ""
  }

  private func replace(_ previous: [CallerDirectoryEntry], with entries: [CallerDirectoryEntry]) async throws {
    reloading = true
    defer { reloading = false }
    try CallerDirectoryEntry.save(entries)
    do {
      try await manager.reloadExtension(withIdentifier: identifier)
    } catch {
      try CallerDirectoryEntry.save(previous)
      throw error
    }
  }

  private func disable() async {
    consent.disable()
    lastResult = ""
    UserDefaults.standard.removeObject(forKey: handledKey)
    pending = 0
    message = ""
    // A poll starts a subscription. Send the stop after any in-flight poll returns.
    if !syncing { await retryStop() }
  }

  private func retryStop() async {
    let ids = consent.pendingStops
    guard !ids.isEmpty, let connection = BittyRunnerConnection.load(),
      ids.contains(connection.sessionIdentity) else { return }
    if (try? await post(connection, ["enabled": false])) != nil {
      consent.stopped(connection.sessionIdentity)
    }
  }

  func setAutomatic(_ enabled: Bool) async throws {
    guard !editing, !enabled || (!syncing && consent.source == nil) else { throw busy }
    editing = true
    revision += 1
    defer { editing = false }
    guard enabled else { await disable(); return }
    guard try await extensionStatus() == .enabled else { throw directoryRequired }
    if CNContactStore.authorizationStatus(for: .contacts) == .notDetermined {
      _ = try? await CNContactStore().requestAccess(for: .contacts)
    }
    guard CNContactStore.authorizationStatus(for: .contacts) == .authorized else { throw contactsRequired }
    guard let connection = BittyRunnerConnection.load() else { throw unavailable }
    // Reset a subscription left behind by an offline disable before opting back in.
    _ = try await post(connection, ["enabled": false])
    // The server may subscribe successfully even if the response never arrives.
    consent.scheduleStop(connection.sessionIdentity)
    do {
      _ = try await poll(connection)
      guard connection.sessionIdentity == BittyRunnerConnection.load()?.sessionIdentity else { throw unavailable }
      guard CNContactStore.authorizationStatus(for: .contacts) == .authorized else { throw contactsRequired }
      consent.enable(connection.sessionIdentity)
    } catch {
      await retryStop()
      throw error
    }
    message = ""
    pending = 0
  }

  func sync() async throws -> Bool {
    guard !editing, !syncing else { return false }
    syncing = true
    defer { syncing = false }
    await retryStop()
    guard !editing, let source = consent.source else { return false }
    let start = revision
    do {
      guard let connection = BittyRunnerConnection.load() else { throw unavailable }
      guard connection.sessionIdentity == source else { throw sourceChanged }
      guard try await extensionStatus() == .enabled else { throw directoryRequired }
      try checkConsent(start, connection)
      let batch = try await poll(connection)
      try checkConsent(start, connection)
      let handled = Set(UserDefaults.standard.stringArray(forKey: handledKey) ?? [])
      let needsContacts = batch.calls.contains { !handled.contains($0.id) && $0.state != "pending" }
      let contacts = needsContacts ? try contactKeys() : []
      let previous = try CallerDirectoryEntry.load()
      let plan = batch.plan(entries: previous, handled: handled, contacts: contacts)
      try checkConsent(start, connection)
      if plan.entries != previous {
        try await replace(previous, with: plan.entries)
        try checkConsent(start, connection)
      }
      if plan.handled != handled { UserDefaults.standard.set(Array(plan.handled), forKey: handledKey) }
      pending = plan.pending
      message = ""
      if let result = plan.lastResult { lastResult = result }
      if !plan.requests.isEmpty {
        let settings = BittyRunnerConnection.readSettingsField("callerLookupSettings") as? [String: String]
        // Keep the work within the background notification budget; the next poll picks up the rest.
        for id in plan.requests.prefix(2) {
          try checkConsent(start, connection)
          _ = try await post(connection, [
            "id": id, "model": settings?["model"] ?? "gpt-5.4-mini", "effort": settings?["effort"] ?? "low",
            "systemPrompt": settings?["systemPrompt"] ?? "{TEL}この番号webで検索して名前だけを教えて",
          ], path: "/caller-id/auto/lookup")
          try checkConsent(start, connection)
          pending += 1
        }
      }
      return plan.entries != previous || !plan.requests.isEmpty
    } catch {
      guard revision == start else {
        await retryStop()
        return false
      }
      message = (error as? Failure)?.errorDescription ?? "自動調査を更新できませんでした。"
      throw Failure(message)
    }
  }

  private func checkConsent(_ start: Int, _ connection: BittyRunnerConnection.Configuration) throws {
    guard revision == start, consent.source == connection.sessionIdentity,
      BittyRunnerConnection.load()?.sessionIdentity == connection.sessionIdentity else { throw unavailable }
    guard CNContactStore.authorizationStatus(for: .contacts) == .authorized else { throw contactsRequired }
  }

  private func contactKeys() throws -> Set<String> {
    let request = CNContactFetchRequest(keysToFetch: [CNContactPhoneNumbersKey as CNKeyDescriptor])
    var keys = Set<String>()
    do {
      try CNContactStore().enumerateContacts(with: request) { contact, _ in
        for number in contact.phoneNumbers {
          if let key = CallerLookupBatch.contactKey(number.value.stringValue) { keys.insert(key) }
        }
      }
    } catch { throw contactsRequired }
    return keys
  }

  private func poll(_ connection: BittyRunnerConnection.Configuration) async throws -> CallerLookupBatch {
    let data = try await post(connection, ["enabled": true])
    guard let batch = try? JSONDecoder().decode(CallerLookupBatch.self, from: data),
      batch.calls.count <= 32 else { throw Failure("Runnerの着信履歴を確認できませんでした。") }
    return batch
  }

  private func post(_ connection: BittyRunnerConnection.Configuration, _ body: [String: Any],
    path: String = "/caller-id/auto") async throws -> Data {
    guard var request = connection.request(path: path, method: "POST", timeout: 7) else { throw unavailable }
    request.httpBody = try JSONSerialization.data(withJSONObject: body)
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    guard let (data, response) = try? await session.data(for: request),
      let http = response as? HTTPURLResponse else { throw unavailable }
    guard (200..<300).contains(http.statusCode) else {
      let result = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
      switch result?["error"] as? String {
      case "call_history_disabled": throw Failure("Macで「Bitty Runner」をセットアップし、通話履歴との連携を有効にしてください。")
      case "call_history_permission_denied": throw Failure("Macの「システム設定」→「プライバシーとセキュリティ」→「フルディスクアクセス」で「Bitty Runner」を許可してください。")
      case "call_history_unavailable": throw Failure("Macの通話履歴を開けません。MacのFaceTimeにiPhoneの着信履歴が表示されるか確認してください。")
      case "call_history_unsupported": throw Failure("このMacの通話履歴の形式には対応していません。")
      default: throw Failure(http.statusCode == 404 ? "Runnerを自動調査対応版に更新してください。" : "自動調査に失敗しました（HTTP \(http.statusCode)）。")
      }
    }
    return data
  }
}

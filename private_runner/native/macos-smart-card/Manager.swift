import AppKit
import CryptoKit
import CryptoTokenKit

@MainActor
private func prompt(_ title: String, _ detail: String, action: String, view: NSView? = nil) -> Bool {
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = detail
    alert.accessoryView = view
    alert.addButton(withTitle: "キャンセル")
    alert.addButton(withTitle: action).keyEquivalent = ""
    if let view { alert.window.initialFirstResponder = view.subviews.first }
    return alert.runModal() == .alertSecondButtonReturn
}

@MainActor
private func waitFor(_ condition: () -> Bool) -> Bool {
    let deadline = ContinuousClock.now + .seconds(5)
    while !condition() {
        guard ContinuousClock.now < deadline else { return false }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
    }
    return true
}

// sc_auth list exposes only public identifiers. Treat an error or unknown
// output as inconclusive, even when the process exits with status zero.
private func canRemove(_ hash: String) -> Bool {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/sbin/sc_auth")
    process.arguments = ["list", "-u", NSUserName()]
    process.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin"]
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = pipe
    do { try process.run() } catch { return false }
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    guard process.terminationStatus == 0, let output = String(data: data, encoding: .utf8) else { return false }
    return Card.unpaired(hash, in: output)
}

@MainActor
private func manage() throws -> String? {
    guard getuid() != 0, getuid() == geteuid(),
          NSRunningApplication.runningApplications(withBundleIdentifier: "com.bitty.SmartCard").count == 1,
          waitFor({ TKTokenDriver.Configuration.driverConfigurations[Card.classID] != nil }),
          let driver = TKTokenDriver.Configuration.driverConfigurations[Card.classID]
    else { return "拡張機能と起動中のアプリ数を確認できません。設定は変更していません。" }
    let watcher = TKTokenWatcher()
    let tokenID = Card.classID + ":" + Card.instanceID
    func absent() -> Bool {
        driver.tokenConfigurations[Card.instanceID] == nil && !watcher.tokenIDs.contains(tokenID)
    }

    if let existing = driver.tokenConfigurations[Card.instanceID] {
        guard let identity = Card.identity(existing) else { return "既存カードを識別できないため変更しません。" }
        let hash = identity.hash.map { String(format: "%02X", $0) }.joined()
        guard canRemove(hash) else {
            return "ペアリングの解除を確認できないため削除しません。\n公開鍵の識別子　\(hash)"
        }
        guard prompt("このカードを削除しますか？", """
            公開鍵の識別子　\(hash)

            このMacからBittyのカードを削除すると元に戻せません。macOSのアカウントとのペアリングは残ります。
            先に本人のパスワードで復帰できることと、このカードのペアリングを解除したことを確認してください。
            """, action: "カードを削除") else { return nil }
        guard let current = driver.tokenConfigurations[Card.instanceID],
              Card.identity(current)?.certificate == identity.certificate, canRemove(hash)
        else { return "カードとペアリング状態の再確認ができず、削除を中止しました。" }
        driver.removeTokenConfiguration(for: Card.instanceID)
        return waitFor(absent) ? "カードを削除しました。ペアリングは変更していません。" : "削除を確認できませんでした。"
    }

    guard SecureEnclave.isAvailable, absent() else { return "Secure Enclaveまたはカードの状態を確認できません。" }
    let entry = NSSecureTextField(frame: NSRect(x: 0, y: 34, width: 310, height: 26))
    let repeatEntry = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 310, height: 26))
    entry.placeholderString = "専用PIN（半角数字\(Card.digits.lowerBound)〜\(Card.digits.upperBound)桁）"
    repeatEntry.placeholderString = "確認のため再入力"
    let fields = NSView(frame: NSRect(x: 0, y: 0, width: 310, height: 60))
    fields.addSubview(entry)
    fields.addSubview(repeatEntry)
    entry.nextKeyView = repeatEntry
    defer { entry.stringValue = ""; repeatEntry.stringValue = "" }
    guard prompt("このMac専用のカードを発行しますか？", """
        このカードは本人が毎回PINを入力して使います。推測されにくい専用の数字を選んでください。Macのパスワードは入力しないでください。

        発行後にmacOSからペアリングを求められる場合があります。ペアリングは別の操作で、ログイン方法が追加されます。
        """, action: "カードを発行", view: fields) else { return nil }
    guard Card.valid(entry.stringValue), entry.stringValue == repeatEntry.stringValue
    else { return "PINの桁数または一致を確認できません。発行していません。" }

    let key = try DeviceKey()
    let der = try certificate(publicKey: key.publicKey) { try key.signature(for: $0) }
    let box = try AES.GCM.seal(key.dataRepresentation,
                               using: Card.wrappingKey(pin: entry.stringValue, certificate: der),
                               authenticating: der)
    guard let sealed = box.combined,
          let cert = SecCertificateCreateWithData(nil, der as CFData),
          let leaf = TKTokenKeychainCertificate(certificate: cert, objectID: Card.certID),
          let signer = TKTokenKeychainKey(certificate: cert, objectID: Card.keyID),
          let hash = signer.publicKeyHash,
          try Card.open(sealed, certificate: der, pin: entry.stringValue).publicKey.x963Representation
              == key.publicKey.x963Representation
    else { throw TKError(.badParameter) }
    entry.stringValue = ""
    repeatEntry.stringValue = ""
    leaf.label = Card.name
    signer.label = Card.name
    signer.isSuitableForLogin = true
    signer.canSign = true
    signer.canDecrypt = false
    signer.canPerformKeyExchange = false
    signer.constraints = [Card.sign: "PIN" as NSString]

    guard absent() else { return "カードの状態が変わったため発行を中止しました。" }
    let config = driver.addTokenConfiguration(for: Card.instanceID)
    config.configurationData = sealed
    config.keychainItems = [leaf, signer]
    guard waitFor({ watcher.tokenIDs.contains(tokenID) }),
          let stored = driver.tokenConfigurations[Card.instanceID],
          Card.identity(stored)?.hash == hash, stored.configurationData == sealed else {
        // The system pairing sheet could already be open. Never pull a card
        // out from under a live pairing just because discovery took too long.
        return "カードの検出を確認できません。自動削除はしていません。ペアリングを中止してからアプリを開き直してください。"
    }
    return "カードを発行しました。ペアリングは未確認です。\n公開鍵の識別子　" + hash.map { String(format: "%02X", $0) }.joined()
}

@main
enum Manager {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        app.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = Card.name
        do {
            guard let text = try manage() else { return }
            alert.informativeText = text
        } catch {
            alert.informativeText = "カードを準備できませんでした。発行していません。"
        }
        alert.runModal()
    }
}

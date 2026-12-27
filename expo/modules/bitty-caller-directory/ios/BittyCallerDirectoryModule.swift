import CallKit
import ExpoModulesCore

public final class BittyCallerDirectoryModule: Module {
  private let manager = CXCallDirectoryManager.sharedInstance
  private let identifier = (Bundle.main.bundleIdentifier ?? "") + ".callerid"
  @MainActor private var updating = false

  public func definition() -> ModuleDefinition {
    Name("BittyCallerDirectory")
    AsyncFunction("getStatus") { () async throws -> String in
      switch try await self.manager.enabledStatusForExtension(withIdentifier: self.identifier) {
      case .enabled: return "enabled"
      case .disabled: return "disabled"
      default: return "unknown"
      }
    }
    AsyncFunction("openSettings") { () async throws in
      try await self.manager.openSettings()
    }
    AsyncFunction("setEntry") { (phone: String, name: String) async throws in
      try await self.update(CallerDirectoryEntry.parse(phone: phone, name: name))
    }
  }

  @MainActor private func update(_ entry: CallerDirectoryEntry?) async throws {
    guard !updating else {
      throw NSError(domain: "BittyCallerDirectory", code: 3,
        userInfo: [NSLocalizedDescriptionKey: "着信識別を更新中です。"])
    }
    updating = true
    defer { updating = false }

    let status = try await manager.enabledStatusForExtension(withIdentifier: identifier)
    if status == .disabled && entry == nil {
      try CallerDirectoryEntry.save(nil)
      return
    }
    guard status == .enabled else {
      throw NSError(domain: "BittyCallerDirectory", code: 1,
        userInfo: [NSLocalizedDescriptionKey: "設定でBittyの着信識別を有効にしてください。"])
    }
    let previous = try CallerDirectoryEntry.load()
    try CallerDirectoryEntry.save(entry)
    do {
      try await manager.reloadExtension(withIdentifier: identifier)
    } catch {
      try CallerDirectoryEntry.save(previous)
      throw error
    }
  }
}

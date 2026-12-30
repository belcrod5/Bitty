import CallKit
import ExpoModulesCore
import UIKit

public final class BittyCallerDirectoryModule: Module {
  private let directory = AutomaticCallerLookup.shared

  public func definition() -> ModuleDefinition {
    Name("BittyCallerDirectory")
    AsyncFunction("getStatus") { () async throws -> String in
      switch try await self.directory.extensionStatus() {
      case .enabled: return "enabled"
      case .disabled: return "disabled"
      default: return "unknown"
      }
    }
    AsyncFunction("openSettings") { () async throws in
      try await CXCallDirectoryManager.sharedInstance.openSettings()
    }
    AsyncFunction("setEntry") { (phone: String, name: String, expectedName: String?) async throws in
      if phone.isEmpty && name.isEmpty && expectedName == nil {
        try await self.directory.update(.clear)
      } else {
        try await self.directory.update(.set(phone: phone, name: name, expectedName: expectedName, renameOnly: false))
      }
    }
    AsyncFunction("renameEntry") { (phone: String, previousName: String, name: String) async throws in
      try await self.directory.update(.set(phone: phone, name: name, expectedName: previousName, renameOnly: true))
    }
    AsyncFunction("removeEntry") { (phone: String, name: String) async throws in
      try await self.directory.update(.remove(phone: phone, name: name))
    }
    AsyncFunction("setAutomatic") { (enabled: Bool) async throws in
      try await self.directory.setAutomatic(enabled)
    }
    AsyncFunction("syncAutomatic") { () async throws in
      _ = try await self.directory.sync()
    }
    AsyncFunction("getAutomaticStatus") { () async throws -> [String: Any] in
      try await self.directory.status()
    }
  }
}

public final class BittyCallerRefreshSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any],
    fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
    guard userInfo["bittyCallerRefresh"] as? Int == 1 else { completionHandler(.noData); return }
    Task {
      do {
        let changed = try await AutomaticCallerLookup.shared.sync()
        completionHandler(changed ? .newData : .noData)
      } catch { completionHandler(.failed) }
    }
  }
}

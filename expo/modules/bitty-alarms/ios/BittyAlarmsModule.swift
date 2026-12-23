import ActivityKit
import AlarmKit
import ExpoModulesCore
import SwiftUI

@available(iOS 26.0, *)
struct BittyAlarmMetadata: AlarmMetadata {}

private struct AlarmInput: Decodable {
  let id: UUID
  let label: String
  let time: String
  let weekdays: [Int]
  let snoozeMinutes: Int?
  let sound: String
}

public final class BittyAlarmsModule: Module {
  private let storageKey = "bitty.alarms.v1"
  private var observer: Task<Void, Never>?

  public func definition() -> ModuleDefinition {
    Name("BittyAlarms")
    Events("changed")

    OnStartObserving {
      guard #available(iOS 26.0, *) else { return }
      self.observer = Task { [weak self] in
        for await _ in AlarmManager.shared.alarmUpdates {
          guard !Task.isCancelled else { break }
          self?.sendEvent("changed")
        }
      }
    }
    OnStopObserving { self.observer?.cancel() }

    Function("load") { () -> String? in
      UserDefaults.standard.string(forKey: self.storageKey)
    }
    Function("save") { (value: String) in
      UserDefaults.standard.set(value, forKey: self.storageKey)
    }
    AsyncFunction("authorized") { (request: Bool) async throws -> Bool in
      guard #available(iOS 26.0, *) else { return false }
      let manager = AlarmManager.shared
      if request && manager.authorizationState == .notDetermined {
        _ = try await manager.requestAuthorization()
      }
      return manager.authorizationState == .authorized
    }
    AsyncFunction("states") { () throws -> [String: String] in
      guard #available(iOS 26.0, *) else { return [:] }
      return try Dictionary(uniqueKeysWithValues: AlarmManager.shared.alarms.map {
        ($0.id.uuidString.lowercased(), String(describing: $0.state))
      })
    }
    AsyncFunction("act") { (action: String, uuid: String) throws in
      guard #available(iOS 26.0, *), let id = UUID(uuidString: uuid) else { throw CocoaError(.coderInvalidValue) }
      let manager = AlarmManager.shared
      switch action {
      case "cancel": try manager.cancel(id: id)
      case "stop": try manager.stop(id: id)
      case "snooze": try manager.countdown(id: id)
      default: throw CocoaError(.coderInvalidValue)
      }
    }
    AsyncFunction("schedule") { (payload: String) async throws in
      guard #available(iOS 26.0, *) else { throw CocoaError(.coderInvalidValue) }
      let input = try JSONDecoder().decode(AlarmInput.self, from: Data(payload.utf8))
      try await self.schedule(input)
    }
  }

  @available(iOS 26.0, *)
  private func schedule(_ input: AlarmInput) async throws {
    let days: [Locale.Weekday] = [.sunday, .monday, .tuesday, .wednesday, .thursday, .friday, .saturday]
    let parts = input.time.split(separator: ":").compactMap { Int($0) }
    guard parts.count == 2, (0...23).contains(parts[0]), (0...59).contains(parts[1]),
      input.weekdays.allSatisfy(days.indices.contains) else { throw CocoaError(.coderInvalidValue) }
    let schedule = Alarm.Schedule.relative(.init(
      time: .init(hour: parts[0], minute: parts[1]),
      repeats: input.weekdays.isEmpty ? .never : .weekly(input.weekdays.map { days[$0] })
    ))
    let title: LocalizedStringResource = "\(input.label.isEmpty ? "アラーム" : input.label)"
    let snooze = input.snoozeMinutes.map { minutes in
      AlarmButton(text: "スヌーズ（\(minutes)分）", textColor: .white, systemImageName: "zzz")
    }
    let alert: AlarmPresentation.Alert
    if #available(iOS 26.1, *) {
      alert = .init(title: title, secondaryButton: snooze, secondaryButtonBehavior: snooze == nil ? nil : .countdown)
    } else {
      alert = .init(title: title, stopButton: .init(text: "停止", textColor: .white, systemImageName: "stop.fill"),
        secondaryButton: snooze, secondaryButtonBehavior: snooze == nil ? nil : .countdown)
    }
    let presentation = AlarmPresentation(alert: alert, countdown: snooze == nil ? nil : .init(title: title))
    let configuration = AlarmManager.AlarmConfiguration(
      countdownDuration: input.snoozeMinutes.map { .init(preAlert: nil, postAlert: TimeInterval($0 * 60)) },
      schedule: schedule,
      attributes: AlarmAttributes<BittyAlarmMetadata>(presentation: presentation, tintColor: .orange),
      sound: input.sound == "default" ? .default : .named("bitty-\(input.sound).wav")
    )
    _ = try await AlarmManager.shared.schedule(id: input.id, configuration: configuration)
  }
}

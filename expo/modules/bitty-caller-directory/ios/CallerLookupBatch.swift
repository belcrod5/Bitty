import Foundation

struct CallerLookupBatch: Decodable {
  struct Call: Decodable {
    let id: String
    let phone: String
    let state: String
    let name: String?
  }
  let calls: [Call]

  // Match domestic, international (+81 and +81 (0)), carrier-prefixed and formatted
  // numbers. Prefer skipping a possible contact to sending it for a lookup.
  static func contactKey(_ phone: String) -> String? {
    let base = phone.precomposedStringWithCompatibilityMapping.prefix { !",;#*内xX".contains($0) }
    let digits = base.compactMap { $0.wholeNumberValue }.map(String.init).joined()
    return digits.count >= 9 ? String(digits.suffix(9)) : nil
  }

  struct Plan {
    var entries: [CallerDirectoryEntry]
    var handled: Set<String>
    var requests: [String] = []
    var pending = 0
    var lastResult: String?
  }

  func plan(entries: [CallerDirectoryEntry], handled: Set<String>, contacts: Set<String>) -> Plan {
    var plan = Plan(entries: entries, handled: handled.intersection(calls.map(\.id)))
    for call in calls where !plan.handled.contains(call.id) {
      if call.state == "pending" {
        plan.pending += 1
        continue
      }
      plan.handled.insert(call.id)
      guard let key = Self.contactKey(call.phone), !contacts.contains(key),
        var entry = try? CallerDirectoryEntry.parse(phone: call.phone, name: call.name ?? "不明"),
        entry.phone.wholeMatch(of: #/0[1-9][0-9]{8,9}/#) != nil,
        !plan.entries.contains(where: { $0.number == entry.number }) else { continue }
      switch call.state {
      case "done":
        if entry.label == "不明" {
          plan.lastResult = "直近の調査結果は発信元不明です。"
        } else {
          plan.lastResult = "直近の調査結果は「\(entry.label)」です。"
          entry.automatic = true
          plan.entries = CallerDirectoryEntry.adding(entry, to: plan.entries)
        }
      case "new":
        plan.requests.append(call.id)
        plan.handled.remove(call.id)
      case "failed": plan.lastResult = "直近の自動調査に失敗しました。"
      default: break
      }
    }
    return plan
  }
}

// Store only session digests. Unreachable subscriptions expire on the Runner after 24 hours.
struct CallerConsent: Codable {
  private(set) var source: String?
  private var stops: [String: Date] = [:]

  var pendingStops: Set<String> {
    Set(stops.filter { $0.value > Date() }.keys)
  }

  mutating func disable() {
    guard let source else { return }
    scheduleStop(source)
    self.source = nil
  }

  mutating func scheduleStop(_ id: String) {
    stops = stops.filter { $0.value > Date() }
    stops[id] = Date().addingTimeInterval(86400)
  }

  mutating func stopped(_ id: String) {
    stops.removeValue(forKey: id)
  }

  mutating func enable(_ id: String) {
    stopped(id)
    source = id
  }
}

import Foundation

struct CallerDirectoryEntry: Codable, Equatable {
  let number: Int64
  let label: String
  // Old single-entry files contain manual registrations and have no source field.
  var automatic: Bool?
  var lookedUpAt: Double?

  var phone: String {
    let digits = String(number)
    return digits.hasPrefix("81") ? "0" + digits.dropFirst(2) : "+" + digits
  }

  static func parse(phone: String, name: String) throws -> CallerDirectoryEntry? {
    let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
    let input = phone.trimmingCharacters(in: .whitespacesAndNewlines)
    if input.isEmpty && label.isEmpty { return nil }
    let compact = input.precomposedStringWithCompatibilityMapping.filter {
      !$0.isWhitespace && !$0.unicodeScalars.allSatisfy { $0.properties.isDash } && !"()ー−".contains($0)
    }
    let invalid = NSError(domain: "BittyCallerDirectory", code: 2,
      userInfo: [NSLocalizedDescriptionKey: "電話番号と80文字以内の表示名を確認してください。"])
    let digits: String
    if compact.wholeMatch(of: #/0[1-9][0-9]{8,9}/#) != nil {
      digits = "81" + compact.dropFirst()
    } else if compact.wholeMatch(of: #/\+[1-9][0-9]{7,14}/#) != nil {
      digits = String(compact.dropFirst())
    } else {
      throw invalid
    }
    guard let number = Int64(digits), !label.isEmpty, label.count <= 80,
      label.rangeOfCharacter(from: .controlCharacters) == nil else { throw invalid }
    return CallerDirectoryEntry(number: number, label: label)
  }

  static func adding(_ entry: Self, to entries: [Self]) -> [Self] {
    if entry.automatic == true && entries.contains(where: { $0.number == entry.number }) { return entries }
    var result = entries.filter { $0.number != entry.number }
    var entry = entry
    entry.lookedUpAt = Date().timeIntervalSince1970 * 1000
    result.append(entry)
    if result.count > 200 {
      result.remove(at: result.firstIndex { $0.automatic == true } ?? 0)
    }
    return result
  }

  static func setting(phone: String, name: String, expectedName: String?, renameOnly: Bool, in entries: [Self]) throws -> [Self] {
    let stale = NSError(domain: "BittyCallerDirectory", code: 3,
      userInfo: [NSLocalizedDescriptionKey: "登録内容が変わりました。最新の履歴を確認してください。"])
    guard var entry = try parse(phone: phone, name: name) else { throw stale }
    let index = entries.firstIndex { $0.number == entry.number }
    // Older callers omit expectedName. An empty string requires a new number.
    if let expectedName, (index.map { entries[$0].label } ?? "") != expectedName { throw stale }
    if !renameOnly { return adding(entry, to: entries) }
    guard let index else { throw stale }
    entry.lookedUpAt = entries[index].lookedUpAt
    entry.automatic = false
    var result = entries
    result[index] = entry
    return result
  }

  private static func location() throws -> URL {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "BittyWidgetAppGroup") as? String,
      let directory = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else {
      throw CocoaError(.fileNoSuchFile)
    }
    return directory.appendingPathComponent("caller-directory.json")
  }

  static func decode(_ data: Data) throws -> [Self] {
    let decoder = JSONDecoder()
    if let entries = try? decoder.decode([Self].self, from: data) { return entries }
    return try decoder.decode(Self?.self, from: data).map { [$0] } ?? []
  }

  static func load() throws -> [Self] {
    do {
      return try decode(Data(contentsOf: location()))
    } catch CocoaError.fileReadNoSuchFile {
      return []
    }
  }

  static func save(_ entries: [Self]) throws {
    try JSONEncoder().encode(entries).write(to: location(), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
}

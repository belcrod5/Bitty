import Foundation

struct CallerDirectoryEntry: Codable {
  let number: Int64
  let label: String

  static func parse(phone: String, name: String) throws -> CallerDirectoryEntry? {
    let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
    let input = phone.trimmingCharacters(in: .whitespacesAndNewlines)
    if input.isEmpty && label.isEmpty { return nil }

    let compact = input.filter { !$0.isWhitespace && !"-()".contains($0) }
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

  private static func location() throws -> URL {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "BittyWidgetAppGroup") as? String,
      let directory = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else {
      throw CocoaError(.fileNoSuchFile)
    }
    return directory.appendingPathComponent("caller-directory.json")
  }

  static func load() throws -> CallerDirectoryEntry? {
    do {
      return try JSONDecoder().decode(Self?.self, from: Data(contentsOf: location()))
    } catch CocoaError.fileReadNoSuchFile {
      return nil
    }
  }

  static func save(_ entry: CallerDirectoryEntry?) throws {
    try JSONEncoder().encode(entry).write(to: location(), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
}

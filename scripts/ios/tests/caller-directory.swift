// swiftc expo/modules/bitty-caller-directory/ios/CallerDirectoryEntry.swift scripts/ios/tests/caller-directory.swift -o /tmp/test-caller-directory && /tmp/test-caller-directory
import Foundation

@main
struct CallerDirectoryTests {
  static func main() throws {
    let examples: [(String, Int64)] = [
      ("(03) 1234-5678", 81312345678),
      ("090-1234-5678", 819012345678),
      ("+81 90 1234 5678", 819012345678),
      ("+1 (202) 555-0143", 12025550143),
      ("+123456789012345", 123456789012345),
      ("+12345678", 12345678),
    ]
    for (phone, number) in examples {
      let entry = try CallerDirectoryEntry.parse(phone: phone, name: " テスト ")
      let data = try JSONEncoder().encode(entry)
      let loaded = try JSONDecoder().decode(CallerDirectoryEntry?.self, from: data)
      precondition(loaded?.number == number && loaded?.label == "テスト")
    }

    let removed = try CallerDirectoryEntry.parse(phone: "", name: "")
    let empty = try JSONDecoder().decode(CallerDirectoryEntry?.self, from: JSONEncoder().encode(removed))
    precondition(empty == nil)

    for (phone, label) in [
      ("", "abc"), ("000-1234-5678", "テスト"), ("09012345678", "  "), ("+1234567", "a"),
      ("+1234567890123456", "abc"), ("+1A2345678", "テスト"), ("+12025550143", "abc\nxyz"),
      ("+12025550143", String(repeating: "あ", count: 81)),
    ] {
      do {
        _ = try CallerDirectoryEntry.parse(phone: phone, name: label)
        fatalError("Unexpectedly accepted invalid entry")
      } catch {}
    }
  }
}

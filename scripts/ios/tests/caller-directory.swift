// swiftc expo/modules/bitty-caller-directory/ios/Caller{DirectoryEntry,LookupBatch}.swift scripts/ios/tests/caller-directory.swift -o /tmp/test-caller-directory && /tmp/test-caller-directory
import Foundation

@main
struct CallerDirectoryTests {
  static func main() throws {
    let examples: [(String, Int64)] = [
      ("(03) 1234-5678", 81312345678),
      ("090-1234-5678", 819012345678),
      ("０９０ー１２３４−５６７８", 819012345678),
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

    try testAutomatic()
    try testEdits()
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

  static func testAutomatic() throws {
    typealias Entry = CallerDirectoryEntry
    let old = try Entry.decode(Data(#"{"number":819012345678,"label":"Bitty テスト"}"#.utf8))
    let removed = try Entry.decode(Data("null".utf8))
    precondition(removed.isEmpty)
    precondition(old.count == 1 && old.first?.phone == "09012345678")
    let batch = try JSONDecoder().decode(CallerLookupBatch.self, from: Data(#"""
    {"calls":[
      {"id":"manual","phone":"09012345678","state":"done","name":"override"},
      {"id":"duplicate","phone":"+819012345678","state":"new"},
      {"id":"saved","phone":"08012345678","state":"new"},
      {"id":"nowSaved","phone":"08012345678","state":"done","name":"skip"},
      {"id":"unknown","phone":"0311112222","state":"done","name":"不明"},
      {"id":"match","phone":"+81312345678","state":"done","name":"   テスト商店 "},
      {"id":"foreign","phone":"+12025550143","state":"new"},
      {"id":"broken","phone":"ignore","state":"new"},
      {"id":"processing","phone":"0120123456","state":"pending"},
      {"id":"error","phone":"0120234567","state":"failed"},
      {"id":"query","phone":"0521234567","state":"new"}
    ]}
    """#.utf8))
    let contactNumbers = ["080-1234-5678", "＋８１ （０）８０ー１２３４ー５６７８", "+81 (80) 1234 5678;123", "18608012345678"]
    let keys = Set(contactNumbers.compactMap(CallerLookupBatch.contactKey))
    precondition(keys == ["012345678"])
    let noContacts = batch.plan(entries: old, handled: [], contacts: [])
    precondition(noContacts.entries.first == old.first && noContacts.requests == ["saved", "query"])
    let plan = batch.plan(entries: old, handled: ["expired"], contacts: keys)
    precondition(plan.requests == ["query"] && plan.pending == 1)
    precondition(plan.lastResult == "直近の自動調査に失敗しました。")
    precondition(!plan.handled.contains("expired"))
    precondition(plan.entries.map(\.label) == ["Bitty テスト", "不明", "テスト商店"])
    precondition(plan.entries.first?.lookedUpAt == nil)
    precondition(plan.entries.dropFirst().allSatisfy { $0.automatic == true && $0.lookedUpAt != nil })
    let decoded = try Entry.decode(JSONEncoder().encode(plan.entries))
    precondition(decoded == plan.entries)
    let next = batch.plan(entries: decoded, handled: plan.handled, contacts: [])
    precondition(next.entries == decoded && next.requests == ["query"] && next.lastResult == nil)
    let unknown = CallerLookupBatch(calls: batch.calls.filter { ["unknown", "nowSaved"].contains($0.id) })
    let result = unknown.plan(entries: [], handled: [], contacts: keys)
    precondition(result.lastResult == "直近の調査結果は「不明」です。")
    precondition(result.entries.map(\.phone) == ["0311112222"])
    let known = CallerLookupBatch(calls: batch.calls.filter { $0.id == "match" })
    precondition(known.plan(entries: [], handled: [], contacts: []).lastResult == "直近の調査結果は「テスト商店」です。")
    var consent = CallerConsent()
    consent.scheduleStop("a")
    precondition(consent.source == nil && consent.pendingStops == ["a"])
    consent.enable("a")
    precondition(consent.source == "a" && consent.pendingStops.isEmpty)
    consent.disable()
    consent = try JSONDecoder().decode(CallerConsent.self, from: JSONEncoder().encode(consent))
    precondition(consent.source == nil && consent.pendingStops == ["a"])
    consent.enable("b")
    precondition(consent.source == "b" && consent.pendingStops == ["a"])
    consent.stopped("a")
    precondition(consent.source == "b" && consent.pendingStops.isEmpty)
    consent.disable()
    consent.enable("b")
    precondition(consent.source == "b" && consent.pendingStops.isEmpty)
    var items = decoded
    for i in 0..<210 {
      items = Entry.adding(Entry(number: 819011110000 + Int64(i), label: "自動", automatic: true), to: items)
    }
    precondition(items.count == 200 && items.first == old.first)
    let replacement = Entry(number: items.last!.number, label: "手動")
    items = Entry.adding(replacement, to: items)
    precondition(items.count == 200 && items.last?.label == replacement.label && items.last?.automatic != true)
    precondition(Set(items.map(\.number)).count == 200)
  }

  static func testEdits() throws {
    typealias Entry = CallerDirectoryEntry
    let old = Entry(number: 819012345678, label: "旧登録")
    let unknown = Entry(number: 81311112222, label: "不明", automatic: true, lookedUpAt: 1000)
    let entries = [unknown, old]
    let renamed = try Entry.setting(phone: "03-1111-2222", name: " 田中さん ", expectedName: "不明",
      renameOnly: true, in: entries)
    precondition(renamed.count == 2 && renamed[1] == old)
    precondition(renamed[0].label == "田中さん" && renamed[0].automatic == false && renamed[0].lookedUpAt == 1000)
    precondition(Entry.adding(unknown, to: renamed) == renamed)
    let editedOld = try Entry.setting(phone: old.phone, name: "更新", expectedName: old.label, renameOnly: true, in: entries)
    precondition(editedOld[1].lookedUpAt == nil)
    let checked = try Entry.setting(phone: unknown.phone, name: "テスト商店", expectedName: "不明",
      renameOnly: false, in: entries)
    precondition(checked.count == 2 && checked[0] == old && checked[1].label == "テスト商店")
    precondition((checked[1].lookedUpAt ?? 0) > 1000)
    let created = try Entry.setting(phone: old.phone, name: "不明", expectedName: "", renameOnly: false, in: [])
    precondition(created.count == 1 && created[0].lookedUpAt != nil)
    let legacy = try Entry.setting(phone: old.phone, name: "手動", expectedName: nil, renameOnly: false, in: created)
    precondition(legacy.count == 1 && legacy[0].label == "手動")
    for (snapshot, expected, renameOnly) in [
      (renamed, "不明", true), (renamed, "不明", false), (renamed, "", false), ([], "不明", true),
      ([], "", true), ([], "不明", false)
    ] {
      do {
        _ = try Entry.setting(phone: unknown.phone, name: "上書き", expectedName: expected, renameOnly: renameOnly, in: snapshot)
        fatalError("Unexpectedly applied a stale edit")
      } catch {}
    }
  }
}

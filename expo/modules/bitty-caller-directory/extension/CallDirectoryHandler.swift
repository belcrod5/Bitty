import CallKit

final class CallDirectoryHandler: CXCallDirectoryProvider {
  override func beginRequest(with context: CXCallDirectoryExtensionContext) {
    do {
      let entries = try CallerDirectoryEntry.load()
      if context.isIncremental { context.removeAllIdentificationEntries() }
      for entry in entries.sorted(by: { $0.number < $1.number }) {
        context.addIdentificationEntry(withNextSequentialPhoneNumber: entry.number, label: entry.label)
      }
      context.completeRequest()
    } catch {
      context.cancelRequest(withError: error)
    }
  }
}

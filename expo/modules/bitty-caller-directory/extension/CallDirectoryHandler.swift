import CallKit

final class CallDirectoryHandler: CXCallDirectoryProvider {
  override func beginRequest(with context: CXCallDirectoryExtensionContext) {
    do {
      let entry = try CallerDirectoryEntry.load()
      if context.isIncremental { context.removeAllIdentificationEntries() }
      if let entry {
        context.addIdentificationEntry(withNextSequentialPhoneNumber: entry.number, label: entry.label)
      }
      context.completeRequest()
    } catch {
      context.cancelRequest(withError: error)
    }
  }
}

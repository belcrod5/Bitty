import CoreGraphics
import Foundation

func screenLock(_ session: [String: Any]?) -> String {
    guard let session,
          session[kCGSessionUserIDKey as String] as? uid_t == getuid(),
          session[kCGSessionOnConsoleKey as String] as? Bool == true,
          session[kCGSessionLoginDoneKey as String] as? Bool == true
    else { return "unknown" }

    // macOS can omit the lock flag on an unlocked console.
    guard let flag = session["CGSSessionScreenIsLocked"] else { return "false" }
    guard let value = flag as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID()
    else { return "unknown" }
    return String(value.boolValue)
}

print(screenLock(CGSessionCopyCurrentDictionary() as? [String: Any]))

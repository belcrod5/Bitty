# Native composer paste checks

Run on macOS with Xcode, installed Expo dependencies and iOS Pods:

```sh
python3 expo/tests/composer-paste-native/compile.py
python3 expo/tests/composer-paste-native/run.py
python3 expo/tests/composer-paste-native/run-macos.py
```

The compile check uses the production iOS and macOS modules, installed React
headers, and real UIKit/AppKit and ImageIO SDKs. The iOS app uses prebuilt React
Core, so changing an uncompiled React source file would not enable image paste.

The executable harness includes the production iOS module unchanged. UI and React
objects are fixtures; Objective-C method interception, ImageIO metadata, worker
dispatch, and file writes are real. It checks ordinary input, IME composition,
read-only and unrelated editors, context menu restrictions, PNG byte preservation,
events containing file references rather than image bytes, bounded work admission,
staging acknowledgement, restart cleanup in bounded batches, and invalid/oversized
input rejection. Only the test
process's document-directory lookup is redirected to a temporary directory.

The macOS executable includes the production staging module unchanged and uses
a fixture pasteboard, real AppKit/ImageIO, and temporary files. It verifies a
9 MP uncompressed TIFF over 25 MiB becomes a small PNG without sending image
bytes through JavaScript, orientation changes actual pixels, stale change-count
markers are rejected before and after snapshotting, and invalid format, byte,
and dimension errors are distinct.

These checks neither start an app nor read or change Runner data. They do not
replace an iPhone/macOS app build or device validation of paste menus, selection,
IME, undo, or JS-to-native event delivery.

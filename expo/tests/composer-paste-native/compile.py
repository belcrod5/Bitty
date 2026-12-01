#!/usr/bin/env python3
"""Compile production paste modules against installed React and Apple SDKs."""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[3]
expo = repo / "expo"
headers = expo / "ios/Pods/React-Core-prebuilt/React.xcframework/ios-arm64/React.framework/Headers"

with tempfile.TemporaryDirectory(prefix="bitty-paste-compile-") as temporary:
    root = Path(temporary)
    (root / "React").mkdir()
    for folder in headers.iterdir():
        if not folder.is_dir():
            continue
        (root / folder.name).symlink_to(folder)
        for header in folder.glob("*.h"):
            target = root / "React" / header.name
            if not target.exists():
                target.symlink_to(header)
    sdk = subprocess.check_output(["xcrun", "--sdk", "iphoneos", "--show-sdk-path"], text=True).strip()
    subprocess.run([
        "xcrun", "clang", "-fsyntax-only", "-fobjc-arc", "-fblocks",
        "-target", "arm64-apple-ios16.4", "-isysroot", sdk,
        "-I", str(root), "-I", str(headers), "-Wno-nonportable-include-path",
        "-Werror=implicit-function-declaration", "-Werror=objc-method-access",
        str(expo / "modules/bitty-runner-tls/ios/BittyComposerPaste.m"),
    ], check=True)
    print("PASS: iOS paste module compiles with prebuilt React headers and real UIKit/ImageIO")

with tempfile.TemporaryDirectory(prefix="bitty-paste-macos-compile-") as temporary:
    root = Path(temporary)
    (root / "React").mkdir()
    native = expo / "node_modules/react-native-macos"
    for header in (native / "React").rglob("*.h"):
        target = root / "React" / header.name
        if not target.exists():
            target.symlink_to(header)
    (root / "RCTDeprecation").mkdir()
    (root / "RCTDeprecation/RCTDeprecation.h").symlink_to(
        native / "ReactApple/Libraries/RCTFoundation/RCTDeprecation/Exported/RCTDeprecation.h"
    )
    sdk = subprocess.check_output(["xcrun", "--sdk", "macosx", "--show-sdk-path"], text=True).strip()
    subprocess.run([
        "xcrun", "clang++", "-std=c++20", "-fsyntax-only", "-fobjc-arc", "-fblocks",
        "-isysroot", sdk, "-I", str(root), "-Werror=implicit-function-declaration",
        "-Werror=objc-method-access", str(expo / "macos/bitty-macOS/BittyComposerPaste.mm"),
    ], check=True)
    print("PASS: macOS paste module compiles with React Native macOS headers and real AppKit/ImageIO")

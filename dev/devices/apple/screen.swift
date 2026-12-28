// Gives a Mac with no monitor the biggest screen it can have, for as long as it's on. GitHub's start with 1024 × 768,
// which is smaller than Murmur's window.
//
//   xcrun swift screen.swift

import CoreGraphics
import Foundation

let display = CGMainDisplayID()
let modes = CGDisplayCopyAllDisplayModes(display, nil) as? [CGDisplayMode] ?? []
var change: CGDisplayConfigRef?
guard let biggest = modes.max(by: { $0.width * $0.height < $1.width * $1.height }), CGBeginDisplayConfiguration(&change) == .success else { exit(1) }
CGConfigureDisplayWithDisplayMode(change, display, biggest, nil)
exit(CGCompleteDisplayConfiguration(change, .forSession) == .success ? 0 : 1)

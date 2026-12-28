// A mouse for a Mac: it presses at one place on the screen, or draws from there to another, in points from the top left.
// With one place and no time, it only goes there.
//
//   xcrun swiftc mouse.swift -o mouse && ./mouse 400 300 400 300 0.1 && ./mouse 0 0

import CoreGraphics
import Foundation

let given = CommandLine.arguments.dropFirst().compactMap(Double.init)
guard given.count == 5 || given.count == 2 else { exit(64) }

func mouse(_ type: CGEventType, _ at: CGPoint) {
  CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
}

let from = CGPoint(x: given[0], y: given[1])
mouse(.mouseMoved, from)
Thread.sleep(forTimeInterval: 0.05)
if given.count == 2 { exit(0) }
let (to, seconds) = (CGPoint(x: given[2], y: given[3]), given[4])
mouse(.leftMouseDown, from)
let steps = max(1, Int(seconds * 60))
for step in 1...steps {
  Thread.sleep(forTimeInterval: seconds / Double(steps))
  let t = Double(step) / Double(steps)
  if from != to { mouse(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t)) }
}
mouse(.leftMouseUp, to)
Thread.sleep(forTimeInterval: 0.05)

// The iPhone app's relay, run on a Mac, for working on it without a simulator:
// a browser stands in for the app's web view (docs/IOS.md).
//
//   swift run murmur-relay [--shell <built shell folder>] [--storage <folder>]
//
// It listens on this Mac alone and asks for no cookie, so only use it for development.
// MURMUR_FIND=localhost:3000 has it find a Murmur you're running here.

import Foundation
import MurmurKit

var shell: URL?
var storage = FileManager.default.temporaryDirectory.appendingPathComponent("murmur-relay", isDirectory: true)
var arguments = CommandLine.arguments.dropFirst().makeIterator()
while let argument = arguments.next() {
  switch argument {
  case "--shell": shell = arguments.next().map { URL(fileURLWithPath: $0, isDirectory: true) }
  case "--storage": storage = arguments.next().map { URL(fileURLWithPath: $0, isDirectory: true) } ?? storage
  default:
    FileHandle.standardError.write(Data("usage: murmur-relay [--shell <folder>] [--storage <folder>]\n".utf8))
    exit(2)
  }
}

let relay = Relay(app: .init(platform: "macos", device: "Mac", version: "dev"), shell: shell, storage: storage, guarded: false)
relay.onServerChange = { server in
  print(server.map { "Opens \($0.upstream.origin)" } ?? "Opens no Murmur")
}
do {
  try relay.start()
} catch {
  FileHandle.standardError.write(Data("Couldn’t listen: \(error)\n".utf8))
  exit(1)
}
print("Murmur’s relay is at \(relay.origin)")
if let server = relay.server { print("Opens \(server.upstream.origin)") }
dispatchMain()

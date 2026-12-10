// The iPhone app's relay, run on a Mac, for working on it without a simulator:
// a browser stands in for the app's web view (docs/IOS.md).
//
//   swift run murmur-relay [--shell <built shell folder>] [--storage <folder>]
//
// It listens on this Mac alone and asks for no cookie, so only use it for development.
// It reaches a Murmur at a plain address instead of by its key: MURMUR_AT=localhost:3000 is where every code leads.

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

/// Every Murmur, whatever its id, is the one running at this address.
struct Everywhere: Carrier {
  let id = String(repeating: "d", count: 64)
  let direct = DirectCarrier()
  let upstream: Upstream?
  init(at address: String) { upstream = Upstream(origin: "http://\(address)") }
  func open(to remote: Remote, timeout: TimeInterval) async throws -> any Carried {
    direct.place(remote.id, at: upstream)
    return try await direct.open(to: remote, timeout: timeout)
  }
}

let relay = Relay(app: .init(platform: "macos", device: "Mac", version: "dev"), shell: shell, storage: storage, guarded: false)
let says: @Sendable (Server?) -> Void = { server in print(server.map { "Opens \($0.name ?? "a Murmur") (\($0.id.prefix(8))…)" } ?? "Opens no Murmur") }
relay.onServerChange = says
relay.carrier = Everywhere(at: ProcessInfo.processInfo.environment["MURMUR_AT"] ?? "localhost:3000")
do {
  try relay.start()
} catch {
  FileHandle.standardError.write(Data("Couldn’t listen: \(error)\n".utf8))
  exit(1)
}
print("Murmur’s relay is at \(relay.origin)")
if let server = relay.server { says(server) }
dispatchMain()

// The app, kept on the device, so Murmur opens when its server can't be
// reached: away from home, or while the Umbrel restarts. It's what Murmur's
// service worker does in a browser (public/sw.js), done here because a web
// view in an app has no service worker. Only the app itself is kept, never
// anything of anyone's; what it shows then is what the page kept
// (src/state/kept.ts).
//
// A build is kept whole or not at all: every file first, the page last, so a
// kept page always has all it needs. The newest whole build is the one used.

import CryptoKit
import Foundation

/// What a build of the web app is made of, as its service worker lists it (`const SHELL = {…}` in sw.js, written by vite.config.ts).
struct Build: Codable, Equatable {
  var version: String
  var files: [String]

  /// Reads it out of the worker's source. Nil for a server from before the app was kept, or a development build.
  static func read(worker source: String) -> Build? {
    guard let start = source.range(of: "const SHELL = {") else { return nil }
    let from = source.index(before: start.upperBound)
    let line = source[from...].prefix { $0 != "\n" && $0 != "\r" }
    guard let build = try? JSONDecoder().decode(Build.self, from: Data(line.utf8)),
      !build.version.isEmpty, build.version.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }),
      build.files.allSatisfy({ $0.hasPrefix("/") && !$0.contains("..") })
    else { return nil }
    return build
  }
}

/// Read and written on the relay's queue alone.
final class KeptStore: @unchecked Sendable {
  struct File {
    var type: String
    var data: Data
  }

  private struct Manifest: Codable {
    var version: String
    /// Each file's path, and its content type.
    var types: [String: String]
  }

  static let page = "/index.html"
  private let root: URL
  private var manifest: Manifest?
  private let files = FileManager.default

  /// One Murmur's kept builds live in one folder.
  init(root: URL) {
    self.root = root
    manifest = (try? Data(contentsOf: root.appendingPathComponent("current.json"))).flatMap { try? JSONDecoder().decode(Manifest.self, from: $0) }
  }

  /// The build kept whole, if there is one.
  var version: String? { manifest?.version }

  private func folder(_ version: String) -> URL { root.appendingPathComponent(version, isDirectory: true) }

  private func place(_ path: String, in version: String) -> URL {
    let name = SHA256.hash(data: Data(path.utf8)).map { String(format: "%02x", $0) }.joined()
    return folder(version).appendingPathComponent(name)
  }

  /// Whether a path is one of the kept build's own files (the page aside).
  func has(_ path: String) -> Bool {
    path != Self.page && manifest?.types[path] != nil
  }

  func file(_ path: String) -> File? {
    guard let manifest, let type = manifest.types[path], let data = try? Data(contentsOf: place(path, in: manifest.version), options: .mappedIfSafe) else { return nil }
    return File(type: type, data: data)
  }

  var page: File? { file(Self.page) }

  // ── Keeping a build ───────────────────────────────────────────────────────

  /// The files of a build still to fetch.
  func missing(_ build: Build) -> [String] {
    build.files.filter { !files.fileExists(atPath: place($0, in: build.version).path) }
  }

  func store(_ path: String, _ data: Data, in version: String) throws {
    try files.createDirectory(at: folder(version), withIntermediateDirectories: true)
    try data.write(to: place(path, in: version), options: .atomic)
  }

  /// Makes a build the kept one, once all of it is here (its page last), and lets earlier builds go.
  func finish(_ build: Build, types: [String: String]) throws {
    // Files stored on an earlier, interrupted try keep the type they came with then.
    let next = Manifest(version: build.version, types: noted(in: build.version).merging(types) { _, new in new })
    try JSONEncoder().encode(next).write(to: root.appendingPathComponent("current.json"), options: .atomic)
    manifest = next
    for name in (try? files.contentsOfDirectory(atPath: root.path)) ?? [] where name != build.version && name != "current.json" {
      try? files.removeItem(at: root.appendingPathComponent(name))
    }
  }

  /// Remembers the types of what's stored so far, for a build that's interrupted before it's whole.
  /// Added to what earlier tries remembered: the next try fetches only what's missing, and knows only those types.
  func note(types: [String: String], in version: String) {
    let known = noted(in: version).merging(types) { _, new in new }
    try? JSONEncoder().encode(known).write(to: folder(version).appendingPathComponent("types.json"), options: .atomic)
  }

  private func noted(in version: String) -> [String: String] {
    (try? Data(contentsOf: folder(version).appendingPathComponent("types.json"))).flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:]
  }

  func forget() {
    try? files.removeItem(at: root)
    manifest = nil
  }
}

/// Fetches a build's files from its Murmur into the store, a few at a time.
final class Keeper: @unchecked Sendable {
  private let queue: DispatchQueue
  /// A page just opened asks once; the next few don't ask again.
  static var pause: TimeInterval = 30
  private var running = false
  private var lookedAt = Date.distantPast

  init(queue: DispatchQueue) {
    self.queue = queue
  }

  /// Murmur's own answer, not a sign-in page it was sent to or an error (sw.js's `theApps`).
  private static func theApps(_ answer: Answer, html: Bool) -> Bool {
    guard answer.status == 200 else { return false }
    let type = (answer.head["Content-Type"] ?? "").lowercased()
    return html ? type.contains("text/html") : true
  }

  /// Looks at what build the Murmur is serving and keeps it, unless it's kept already. Called on `queue`.
  func keep(via dial: @escaping Dialer, cookies: String?, into store: KeptStore) {
    guard !running, Date().timeIntervalSince(lookedAt) > Keeper.pause else { return }
    running = true
    lookedAt = Date()
    let queue = self.queue
    Task {
      await Self.run(dial, cookies: cookies, store: store, queue: queue)
      queue.async { self.running = false }
    }
  }

  private static func run(_ dial: @escaping Dialer, cookies: String?, store: KeptStore, queue: DispatchQueue) async {
    guard case .success(let worker) = await Ask.send(via: dial, "GET", "/sw.js", cookies: cookies, queue: queue),
      worker.status == 200, let build = Build.read(worker: String(decoding: worker.body, as: UTF8.self))
    else { return }
    let kept = await on(queue) { store.version }
    guard kept != build.version else { return }

    var types: [String: String] = [:]
    let missing = await on(queue) { store.missing(build) }
    // A few at a time: a phone on a slow connection shouldn't be asked for 150 files at once.
    for start in stride(from: 0, to: missing.count, by: 6) {
      let batch = Array(missing[start..<min(start + 6, missing.count)])
      let answers = await withTaskGroup(of: (String, Answer?).self) { group in
        for path in batch {
          group.addTask {
            guard case .success(let answer) = await Ask.send(via: dial, "GET", path, cookies: cookies, queue: queue, timeout: 30) else { return (path, nil) }
            return (path, answer)
          }
        }
        var all: [(String, Answer?)] = []
        for await answer in group { all.append(answer) }
        return all
      }
      for (path, answer) in answers {
        // Whatever stops it (the connection dropping, a sign-in page answering in a file's place) leaves it for next time.
        guard let answer, theApps(answer, html: path.hasSuffix(".html")), !(answer.head["Content-Type"] ?? "").lowercased().contains("text/html") || path.hasSuffix(".html") else {
          await on(queue) { store.note(types: types, in: build.version) }
          return
        }
        types[path] = answer.head["Content-Type"] ?? "application/octet-stream"
        let stored = await on(queue) { (try? store.store(path, answer.body, in: build.version)) != nil }
        guard stored else { return }
      }
      await on(queue) { store.note(types: types, in: build.version) }
    }
    guard case .success(let page) = await Ask.send(via: dial, "GET", KeptStore.page, cookies: cookies, queue: queue), theApps(page, html: true) else { return }
    types[KeptStore.page] = page.head["Content-Type"] ?? "text/html; charset=utf-8"
    await on(queue) {
      guard (try? store.store(KeptStore.page, page.body, in: build.version)) != nil else { return }
      try? store.finish(build, types: types)
    }
  }

  private static func on<T>(_ queue: DispatchQueue, _ work: @escaping () -> T) async -> T {
    await withCheckedContinuation { continuation in queue.async { continuation.resume(returning: work()) } }
  }
}

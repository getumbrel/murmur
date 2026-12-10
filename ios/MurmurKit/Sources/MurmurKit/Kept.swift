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

/// What a build of the web app is made of: either from `/murmur/shell.json` (with per-file SHA-256 digests)
/// or, for older Murmur releases, from its service worker (`const SHELL = {…}` in `/sw.js`, written by vite.config.ts).
struct Build: Codable, Equatable, Sendable {
  static let maxFiles = 500
  static let maxBuildBytes = 100 * 1024 * 1024

  var version: String
  var files: [String]
  /// Expected lowercase SHA-256 hex digest per path (present when loaded from `/murmur/shell.json`).
  var hashes: [String: String] = [:]

  enum CodingKeys: String, CodingKey {
    case version, files
  }

  init(version: String, files: [String], hashes: [String: String] = [:]) {
    self.version = version
    self.files = files
    self.hashes = hashes
  }

  private struct ShellManifest: Decodable {
    struct Entry: Decodable {
      var path: String
      var sha256: String
    }
    var version: String
    var files: [Entry]
  }

  static func isValidVersion(_ version: String) -> Bool {
    guard !version.isEmpty, version.count <= 64 else { return false }
    return version.unicodeScalars.allSatisfy { s in
      let v = s.value
      return (0x30...0x39).contains(v) || (0x41...0x5A).contains(v) || (0x61...0x7A).contains(v) || v == 0x2D || v == 0x5F
    }
  }

  static func isValidPath(_ path: String) -> Bool {
    guard path.hasPrefix("/"), !path.hasPrefix("//"), path.count <= 512 else { return false }
    // Printable ASCII static asset path only: no whitespace, CTLs, '?', '#', or '\'.
    let asciiOK = path.unicodeScalars.allSatisfy { s in
      let v = s.value
      return (0x21...0x7E).contains(v) && v != 0x3F && v != 0x23 && v != 0x5C
    }
    guard asciiOK, !path.contains("..") else { return false }
    var candidates = [path.lowercased()]
    if path.contains("%") {
      guard let decoded = path.removingPercentEncoding else { return false }
      let decodedOK = decoded.unicodeScalars.allSatisfy { s in
        let v = s.value
        return (0x21...0x7E).contains(v) && v != 0x3F && v != 0x23 && v != 0x5C
      }
      guard decodedOK, !decoded.hasPrefix("//"), !decoded.contains("..") else { return false }
      candidates.append(decoded.lowercased())
    }
    for candidate in candidates {
      for forbidden in ["/__app", "/murmur", "/hermes"] {
        if candidate == forbidden || candidate.hasPrefix(forbidden + "/") { return false }
      }
    }
    return true
  }

  static func isValidSHA256(_ hex: String) -> Bool {
    guard hex.count == 64 else { return false }
    return hex.unicodeScalars.allSatisfy { s in
      let v = s.value
      return (0x30...0x39).contains(v) || (0x41...0x46).contains(v) || (0x61...0x66).contains(v)
    }
  }

  static func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }

  /// Reads `/murmur/shell.json` (`{ version, files: [{ path, sha256 }] }`), strictly validating every path and hash.
  static func read(manifest data: Data) -> Build? {
    guard let manifest = try? JSONDecoder().decode(ShellManifest.self, from: data),
      isValidVersion(manifest.version),
      manifest.files.count <= maxFiles
    else { return nil }
    var files: [String] = []
    var hashes: [String: String] = [:]
    files.reserveCapacity(manifest.files.count)
    for entry in manifest.files {
      guard isValidPath(entry.path), isValidSHA256(entry.sha256) else { return nil }
      let digest = entry.sha256.lowercased()
      if let existing = hashes[entry.path] {
        guard existing == digest else { return nil }
        continue
      }
      hashes[entry.path] = digest
      if entry.path != KeptStore.page {
        files.append(entry.path)
      }
    }
    return Build(version: manifest.version, files: files, hashes: hashes)
  }

  /// Reads it out of the worker's source. Nil for a server from before the app was kept, or a development build.
  static func read(worker source: String) -> Build? {
    guard let start = source.range(of: "const SHELL = {") else { return nil }
    let from = source.index(before: start.upperBound)
    let line = source[from...].prefix { $0 != "\n" && $0 != "\r" }
    guard let build = try? JSONDecoder().decode(Build.self, from: Data(line.utf8)),
      isValidVersion(build.version),
      build.files.count <= maxFiles,
      build.files.allSatisfy(isValidPath)
    else { return nil }
    var seen = Set<String>()
    let uniqueFiles = build.files.filter { $0 != KeptStore.page && seen.insert($0).inserted }
    return Build(version: build.version, files: uniqueFiles)
  }
}

/// Read and written on the relay's queue alone.
final class KeptStore: @unchecked Sendable {
  enum StoreError: Error {
    case forgotten
  }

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
  private(set) var forgotten = false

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

  /// The files of a build still to fetch (missing either on disk or from the recorded content-types map).
  func missing(_ build: Build) -> [String] {
    let types = noted(in: build.version)
    return build.files.filter { path in
      types[path] == nil || !files.fileExists(atPath: place(path, in: build.version).path)
    }
  }

  /// Total bytes already stored on disk for a partially downloaded build.
  func storedBytes(for build: Build) -> Int {
    let types = noted(in: build.version)
    var total = 0
    for path in build.files where types[path] != nil {
      let url = place(path, in: build.version)
      if let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize {
        total += size
      }
    }
    return total
  }

  func store(_ path: String, _ data: Data, in version: String) throws {
    guard !forgotten else { throw StoreError.forgotten }
    try files.createDirectory(at: folder(version), withIntermediateDirectories: true)
    try data.write(to: place(path, in: version), options: .atomic)
  }

  /// Makes a build the kept one, once all of it is here (its page last), and lets earlier builds go.
  func finish(_ build: Build, types: [String: String]) throws {
    guard !forgotten else { throw StoreError.forgotten }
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
    guard !forgotten, !types.isEmpty else { return }
    try? files.createDirectory(at: folder(version), withIntermediateDirectories: true)
    let known = noted(in: version).merging(types) { _, new in new }
    try? JSONEncoder().encode(known).write(to: folder(version).appendingPathComponent("types.json"), options: .atomic)
  }

  private func noted(in version: String) -> [String: String] {
    (try? Data(contentsOf: folder(version).appendingPathComponent("types.json"))).flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:]
  }

  func forget() {
    forgotten = true
    try? files.removeItem(at: root)
    manifest = nil
  }
}

/// Fetches a build's files from its Murmur into the store, a few at a time.
final class Keeper: @unchecked Sendable {
  private let queue: DispatchQueue
  /// A page just opened asks once; the next few don't ask again.
  static var pause: TimeInterval = 30
  // Accessed on `queue`:
  private var tasks: [String: Task<Void, Never>] = [:]
  private var stores: [String: KeptStore] = [:]
  private var lookedAt: [String: Date] = [:]
  private var generations: [String: UInt64] = [:]

  init(queue: DispatchQueue) {
    self.queue = queue
  }

  /// Murmur's own answer, not a sign-in page it was sent to or an error (sw.js's `theApps`).
  private static func theApps(_ answer: Answer, html: Bool) -> Bool {
    guard answer.status == 200 else { return false }
    let type = (answer.head["Content-Type"] ?? "").lowercased()
    return html ? type.contains("text/html") : true
  }

  /// Whether a keep run for `id` with `generation` is still active and its store hasn't been forgotten. On `queue`.
  private func isCurrent(id: String, generation: UInt64, store: KeptStore) -> Bool {
    generations[id] == generation && !store.forgotten
  }

  /// Looks at what build the Murmur is serving and keeps it, unless it's kept already. Called on `queue`.
  func keep(for id: String, via dial: @escaping Dialer, cookies: String?, into store: KeptStore) {
    guard tasks[id] == nil, !store.forgotten else { return }
    if let last = lookedAt[id], Date().timeIntervalSince(last) <= Keeper.pause { return }
    lookedAt[id] = Date()
    let gen = (generations[id] ?? 0) &+ 1
    generations[id] = gen
    stores[id] = store
    let queue = self.queue
    tasks[id] = Task { [weak self] in
      guard let self else { return }
      await Self.run(id: id, generation: gen, keeper: self, dial: dial, cookies: cookies, store: store, queue: queue)
      queue.async {
        if self.generations[id] == gen {
          self.tasks[id] = nil
          self.stores[id] = nil
        }
      }
    }
  }

  /// Cancels any active keep task for `id` and marks its store forgotten so in-flight writes can never resurrect it. On `queue`.
  func cancel(for id: String) {
    generations[id] = (generations[id] ?? 0) &+ 1
    tasks.removeValue(forKey: id)?.cancel()
    stores.removeValue(forKey: id)?.forget()
    lookedAt.removeValue(forKey: id)
  }

  /// Cancels all active keep tasks (e.g. on `Relay.stop()`). On `queue`.
  func cancelAll() {
    for (id, task) in tasks {
      generations[id] = (generations[id] ?? 0) &+ 1
      task.cancel()
    }
    tasks.removeAll()
    stores.removeAll()
  }

  private static func fetchBuild(via dial: @escaping Dialer, cookies: String?, queue: DispatchQueue) async -> Build? {
    // Prefer /murmur/shell.json (with per-file SHA-256 digests); fall back to /sw.js on 404/401 (older Murmur).
    guard case .success(let manifest) = await Ask.send(via: dial, "GET", "/murmur/shell.json", cookies: cookies, queue: queue) else {
      return nil
    }
    if manifest.status == 200 {
      return Build.read(manifest: manifest.body)
    }
    guard manifest.status == 404 || manifest.status == 401 else { return nil }
    guard case .success(let worker) = await Ask.send(via: dial, "GET", "/sw.js", cookies: cookies, queue: queue),
      worker.status == 200
    else { return nil }
    return Build.read(worker: String(decoding: worker.body, as: UTF8.self))
  }

  private static func run(
    id: String, generation: UInt64, keeper: Keeper, dial: @escaping Dialer, cookies: String?, store: KeptStore, queue: DispatchQueue
  ) async {
    guard !Task.isCancelled, let build = await fetchBuild(via: dial, cookies: cookies, queue: queue) else { return }
    let initial: (alive: Bool, version: String?, missing: [String], storedBytes: Int) = await on(queue) {
      let alive = keeper.isCurrent(id: id, generation: generation, store: store)
      guard alive else { return (false, nil, [], 0) }
      return (true, store.version, store.missing(build), store.storedBytes(for: build))
    }
    guard initial.alive, initial.version != build.version else { return }

    var totalBytes = initial.storedBytes
    guard totalBytes <= Build.maxBuildBytes else { return }
    var types: [String: String] = [:]
    let missing = initial.missing

    // A few at a time: a phone on a slow connection shouldn't be asked for 150 files at once.
    for start in stride(from: 0, to: missing.count, by: 6) {
      guard !Task.isCancelled else { return }
      let batch = Array(missing[start..<min(start + 6, missing.count)])
      let answers = await withTaskGroup(of: (String, Answer?).self) { group in
        for path in batch {
          group.addTask {
            guard !Task.isCancelled else { return (path, nil) }
            guard case .success(let answer) = await Ask.send(via: dial, "GET", path, cookies: cookies, queue: queue, timeout: 30) else { return (path, nil) }
            return (path, answer)
          }
        }
        var all: [(String, Answer?)] = []
        for await answer in group { all.append(answer) }
        return all
      }
      for (path, answer) in answers {
        guard !Task.isCancelled else { return }
        // Whatever stops it (the connection dropping, a sign-in page answering in a file's place, a digest mismatch) leaves it for next time.
        guard let answer,
          theApps(answer, html: path.hasSuffix(".html")),
          !(answer.head["Content-Type"] ?? "").lowercased().contains("text/html") || path.hasSuffix(".html")
        else {
          await on(queue) {
            if keeper.isCurrent(id: id, generation: generation, store: store) {
              store.note(types: types, in: build.version)
            }
          }
          return
        }
        if let expected = build.hashes[path], Build.sha256Hex(answer.body) != expected {
          await on(queue) {
            if keeper.isCurrent(id: id, generation: generation, store: store) {
              store.note(types: types, in: build.version)
            }
          }
          return
        }
        totalBytes += answer.body.count
        guard totalBytes <= Build.maxBuildBytes else { return }
        let contentType = answer.head["Content-Type"] ?? "application/octet-stream"
        let stored = await on(queue) { () -> Bool in
          guard !Task.isCancelled, keeper.isCurrent(id: id, generation: generation, store: store) else { return false }
          return (try? store.store(path, answer.body, in: build.version)) != nil
        }
        guard stored else { return }
        types[path] = contentType
      }
      let stillAlive = await on(queue) { () -> Bool in
        guard !Task.isCancelled, keeper.isCurrent(id: id, generation: generation, store: store) else { return false }
        store.note(types: types, in: build.version)
        return true
      }
      guard stillAlive else { return }
    }

    guard !Task.isCancelled,
      case .success(let page) = await Ask.send(via: dial, "GET", KeptStore.page, cookies: cookies, queue: queue),
      theApps(page, html: true)
    else { return }
    if let expected = build.hashes[KeptStore.page], Build.sha256Hex(page.body) != expected { return }
    totalBytes += page.body.count
    guard totalBytes <= Build.maxBuildBytes else { return }
    types[KeptStore.page] = page.head["Content-Type"] ?? "text/html; charset=utf-8"
    await on(queue) {
      guard !Task.isCancelled, keeper.isCurrent(id: id, generation: generation, store: store) else { return }
      guard (try? store.store(KeptStore.page, page.body, in: build.version)) != nil else { return }
      try? store.finish(build, types: types)
    }
  }

  private static func on<T>(_ queue: DispatchQueue, _ work: @escaping () -> T) async -> T {
    await withCheckedContinuation { continuation in queue.async { continuation.resume(returning: work()) } }
  }
}

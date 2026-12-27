// The app, kept on the device, so Murmur opens when its server can't be
// reached: away from home, or while the Umbrel restarts. It's what Murmur's
// service worker does in a browser (public/sw.js), done here because a web
// view in an app has no service worker. Only the app itself is kept, never
// anything of anyone's; what it shows then is what the page kept
// (src/state/kept.ts).
//
// A build is kept whole or not at all: every file first, the page last, so a
// kept page always has all it needs. The newest whole build is the one used.
// The one before it stays until the next page opens, since the page on screen
// may be from it, with parts it hasn't asked for yet.

import CryptoKit
import Foundation
import zlib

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
      guard !candidate.hasPrefix("/./") else { return false }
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
  /// The build this one took the place of, while a page from it may still be on screen.
  private var earlier: Manifest?
  private let files = FileManager.default
  private(set) var forgotten = false

  /// One Murmur's kept builds live in one folder.
  init(root: URL) {
    self.root = root
    if let data = try? Data(contentsOf: root.appendingPathComponent("current.json")),
      let kept = try? JSONDecoder().decode(Manifest.self, from: data), Build.isValidVersion(kept.version) {
      manifest = kept
    }
  }

  /// The build kept whole, if there is one.
  var version: String? { manifest?.version }

  private func folder(_ version: String) -> URL { root.appendingPathComponent(version, isDirectory: true) }

  private func place(_ path: String, in version: String) -> URL {
    let name = SHA256.hash(data: Data(path.utf8)).map { String(format: "%02x", $0) }.joined()
    return folder(version).appendingPathComponent(name)
  }

  /// Whether a path is one of the kept build's own files (the page aside), or of the one before it.
  func has(_ path: String) -> Bool {
    path != Self.page && [manifest, earlier].contains { $0?.types[path] != nil }
  }

  func file(_ path: String) -> File? {
    for case let build? in [manifest, earlier] {
      if let type = build.types[path], let data = contents(path, in: build.version) { return File(type: type, data: data) }
    }
    return nil
  }

  private func contents(_ path: String, in version: String) -> Data? {
    let url = place(path, in: version)
    guard let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize, size <= Ask.limit else { return nil }
    return try? Data(contentsOf: url, options: .mappedIfSafe)
  }

  var page: File? { file(Self.page) }

  // ── Keeping a build ───────────────────────────────────────────────────────

  /// The files of a build still to fetch (missing either on disk or from the recorded content-types map).
  func missing(_ build: Build) -> [String] {
    let types = noted(in: build.version)
    return build.files.filter { path in
      guard let type = types[path], validType(type, for: path), let data = contents(path, in: build.version) else { return true }
      guard let expected = build.hashes[path] else { return false }
      return Build.sha256Hex(data) != expected
    }
  }

  /// Total bytes already stored on disk for a partially downloaded build.
  func storedBytes(for build: Build, missing: Set<String>) -> Int {
    var total = 0
    for path in build.files where !missing.contains(path) {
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

  /// Makes a build the kept one, once all of it is here (its page last), and lets all but the one before it go.
  func finish(_ build: Build, types: [String: String]) throws {
    guard !forgotten else { throw StoreError.forgotten }
    // Files stored on an earlier, interrupted try keep the type they came with then.
    let paths = Set(build.files)
    let known = noted(in: build.version).filter { paths.contains($0.key) }
    let next = Manifest(version: build.version, types: known.merging(types) { _, new in new })
    try JSONEncoder().encode(next).write(to: root.appendingPathComponent("current.json"), options: .atomic)
    earlier = manifest
    manifest = next
    tidy()
  }

  /// A page has opened since the kept build came in, so none is left from the one before it: that goes too.
  func settle() {
    earlier = nil
    tidy()
  }

  private func tidy() {
    let needed = ["current.json", manifest?.version, earlier?.version]
    for name in (try? files.contentsOfDirectory(atPath: root.path)) ?? [] where !needed.contains(name) {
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
    earlier = nil
  }
}

/// Fetches a build's files from its Murmur into the store, a few at a time.
final class Keeper: @unchecked Sendable {
  private let queue: DispatchQueue
  /// Whether an answer says this app and its Murmur have grown apart (`Relay.apart`): a page that says so isn't kept.
  private let apart: (HTTPHead) -> Bool
  /// A page just opened asks once; the next few don't ask again.
  static var pause: TimeInterval = 30
  // Accessed on `queue`:
  private var tasks: [String: Task<Void, Never>] = [:]
  private var stores: [String: KeptStore] = [:]
  private var lookedAt: [String: Date] = [:]
  private var generations: [String: UInt64] = [:]

  init(queue: DispatchQueue, apart: @escaping (HTTPHead) -> Bool) {
    self.queue = queue
    self.apart = apart
  }

  private static let compressible: Set<String> = ["html", "js", "mjs", "css", "svg", "json", "webmanifest", "txt", "xml", "wasm"]

  /// Ask bounds what arrived. Bound what goes on disk separately, even without a digest.
  static func unpack(_ bytes: Data, limit: Int = Ask.limit) -> Data? {
    var stream = z_stream()
    // The gzip wrapper also checks the length and checksum at the end.
    guard inflateInit2_(&stream, MAX_WBITS + 16, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else { return nil }
    defer { inflateEnd(&stream) }
    return bytes.withUnsafeBytes { input in
      stream.next_in = UnsafeMutablePointer(mutating: input.bindMemory(to: UInt8.self).baseAddress)
      stream.avail_in = uInt(input.count)
      var data = Data()
      var buffer = [UInt8](repeating: 0, count: 64 * 1024)
      while true {
        let status = buffer.withUnsafeMutableBufferPointer { out in
          stream.next_out = out.baseAddress
          stream.avail_out = uInt(out.count)
          return inflate(&stream, Z_NO_FLUSH)
        }
        let count = buffer.count - Int(stream.avail_out)
        guard count <= limit - data.count else { return nil }
        data.append(contentsOf: buffer.prefix(count))
        if status == Z_STREAM_END { return stream.avail_in == 0 ? data : nil }
        guard status == Z_OK else { return nil }
      }
    }
  }

  private func file(_ path: String, build: Build, store: KeptStore, dial: @escaping Dialer, cookies: String?) async -> KeptStore.File? {
    let expected = build.hashes[path]
    // A name can stay the same across builds. Check the bytes themselves, off the relay's queue.
    if let expected, let previous = await Self.on(queue, { store.file(path) }),
      validType(previous.type, for: path), Build.sha256Hex(previous.data) == expected {
      return previous
    }
    let gzip = Self.compressible.contains((path as NSString).pathExtension)
    let timeout: TimeInterval = path == KeptStore.page ? 8 : 30
    guard !Task.isCancelled,
      case .success(let answer) = await Ask.send(via: dial, "GET", path, cookies: cookies, queue: queue, timeout: timeout, gzip: gzip),
      answer.status == 200, !apart(answer.head) else { return nil }
    let type = answer.head["Content-Type"] ?? "application/octet-stream"
    guard validType(type, for: path) else { return nil }
    let data: Data
    switch answer.head.all("Content-Encoding").map({ $0.lowercased() }) {
    case [], ["identity"]: data = answer.body
    case ["gzip"]:
      guard gzip, let decoded = Self.unpack(answer.body) else { return nil }
      data = decoded
    default: return nil
    }
    if let expected, Build.sha256Hex(data) != expected { return nil }
    return KeptStore.File(type: type, data: data)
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
    let needed = await on(queue) { () -> Bool in
      guard keeper.isCurrent(id: id, generation: generation, store: store) else { return false }
      guard store.version == build.version else { return true }
      store.settle()
      return false
    }
    guard needed else { return }
    // Only immutable paths and files already on disk are read here. Hashing them mustn't hold up live requests.
    let missing = store.missing(build)
    var totalBytes = store.storedBytes(for: build, missing: Set(missing))
    guard totalBytes <= Build.maxBuildBytes else { return }
    var types: [String: String] = [:]

    // A few at a time: a phone on a slow connection shouldn't be asked for 150 files at once.
    for start in stride(from: 0, to: missing.count, by: 6) {
      guard !Task.isCancelled else { return }
      let batch = Array(missing[start..<min(start + 6, missing.count)])
      let answers = await withTaskGroup(of: (String, KeptStore.File?).self) { group in
        for path in batch {
          group.addTask {
            guard !Task.isCancelled else { return (path, nil) }
            return (path, await keeper.file(path, build: build, store: store, dial: dial, cookies: cookies))
          }
        }
        var all: [(String, KeptStore.File?)] = []
        for await answer in group { all.append(answer) }
        return all
      }
      for (path, answer) in answers {
        guard !Task.isCancelled else { return }
        // Whatever stops it (the connection dropping, a sign-in page answering in a file's place, a digest mismatch) leaves it for next time.
        guard let answer else {
          await on(queue) {
            if keeper.isCurrent(id: id, generation: generation, store: store) {
              store.note(types: types, in: build.version)
            }
          }
          return
        }
        totalBytes += answer.data.count
        guard totalBytes <= Build.maxBuildBytes else { return }
        let stored = await on(queue) { () -> Bool in
          guard !Task.isCancelled, keeper.isCurrent(id: id, generation: generation, store: store) else { return false }
          return (try? store.store(path, answer.data, in: build.version)) != nil
        }
        guard stored else { return }
        types[path] = answer.type
      }
      let stillAlive = await on(queue) { () -> Bool in
        guard !Task.isCancelled, keeper.isCurrent(id: id, generation: generation, store: store) else { return false }
        store.note(types: types, in: build.version)
        return true
      }
      guard stillAlive else { return }
    }

    guard !Task.isCancelled,
      let page = await keeper.file(KeptStore.page, build: build, store: store, dial: dial, cookies: cookies),
      totalBytes + page.data.count <= Build.maxBuildBytes else { return }
    types[KeptStore.page] = page.type
    await on(queue) {
      guard !Task.isCancelled, keeper.isCurrent(id: id, generation: generation, store: store) else { return }
      guard (try? store.store(KeptStore.page, page.data, in: build.version)) != nil else { return }
      try? store.finish(build, types: types)
    }
  }

  private static func on<T>(_ queue: DispatchQueue, _ work: @escaping () -> T) async -> T {
    await withCheckedContinuation { continuation in queue.async { continuation.resume(returning: work()) } }
  }
}

private func validType(_ type: String, for path: String) -> Bool {
  let media = type.split(separator: ";", maxSplits: 1).first?.trimmingCharacters(in: .whitespaces).lowercased()
  return (media == "text/html") == path.hasSuffix(".html")
}

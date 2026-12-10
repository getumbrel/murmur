// The app's own page, and the little it asks of the relay.
//
// Before this device has a Murmur, and when the one it opens can't be reached
// with nothing kept, there is no Murmur to show. The page that stands in is
// built from the web app's own parts (src/features/native/, `npm run
// ios:shell`), bundled with the app and served here under /__app/. A Murmur
// comes to be this device's by the code it shows, through these calls
// (src/features/native/relay.ts):
//
//   GET  /__app/api/state    → {app, murmur, murmurs, reach, removed}: reach is why the page is here in Murmur's place
//                              ("unreachable", "app-too-old", "murmur-too-old"), or null; removed is {name} of a
//                              Murmur that no longer knows this device and was let go of, or null
//   POST /__app/api/pair     {code} → {ok, id} or 422 {error}: shown to its Murmur, which is this device's from now on
//   POST /__app/api/open     {id}   → {ok}: another of the Murmurs this device knows
//   POST /__app/api/forget   {id?}  → {ok}
//
// A page opened at /__app/ asks about the Murmurs this device knows;
// the page at any other address is Murmur's, or this one standing in for it.

import Foundation

extension Exchange {
  private static let types: [String: String] = [
    "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8",
    "svg": "image/svg+xml", "png": "image/png", "webp": "image/webp", "woff2": "font/woff2", "json": "application/json",
  ]

  private var api: String? {
    let path = request.path
    return path.hasPrefix("/__app/api/") ? String(path.dropFirst("/__app/api/".count)) : nil
  }

  func shell() {
    if let api { return call(api) }
    guard request.method == "GET" || request.method == "HEAD" else { return respond(405, "Method Not Allowed") }
    let rest = String(request.path.dropFirst("/__app".count))
    // One of the page's own files, or the page itself for anything else.
    if rest.hasPrefix("/assets/") || (rest.split(separator: "/").last ?? "").contains(".") {
      guard let file = shellFile(rest) else { return respond(404, "Not Found") }
      let csp = file.type == "image/svg+xml" ? "sandbox; frame-ancestors 'none'" : "frame-ancestors 'none'"
      return respond(
        200, "OK", type: file.type,
        headers: [
          .init("Cache-Control", rest.hasPrefix("/assets/") ? "public, max-age=31536000, immutable" : "no-cache"),
          .init("Content-Security-Policy", csp),
        ],
        body: file.data
      )
    }
    shellPage()
  }

  /// The app's own page, at whatever address was asked for.
  func shellPage() {
    guard let page = shellFile("/index.html") else {
      return respond(503, "Service Unavailable", body: Data("Murmur’s own page hasn’t been built yet: npm run ios:shell".utf8))
    }
    respond(200, "OK", type: page.type, headers: [.init("Content-Security-Policy", "frame-ancestors 'none'")], body: page.data)
  }

  private func shellFile(_ path: String) -> KeptStore.File? {
    guard let root = relay.shell?.resolvingSymlinksInPath().standardizedFileURL else { return nil }
    guard let decoded = path.removingPercentEncoding, !decoded.contains("\0"), !decoded.contains("\\") else { return nil }
    let relative = decoded.hasPrefix("/") ? String(decoded.dropFirst()) : decoded
    guard !relative.isEmpty else { return nil }
    let file = root.appendingPathComponent(relative).resolvingSymlinksInPath().standardizedFileURL
    let rootPrefix = root.path.hasSuffix("/") ? root.path : root.path + "/"
    guard file.path.hasPrefix(rootPrefix) else { return nil }
    guard let values = try? file.resourceValues(forKeys: [.isRegularFileKey]), values.isRegularFile == true else { return nil }
    guard let data = try? Data(contentsOf: file) else { return nil }
    return KeptStore.File(type: Self.types[file.pathExtension.lowercased()] ?? "application/octet-stream", data: data)
  }

  // ── The API ───────────────────────────────────────────────────────────────

  private static func json(_ server: Server) -> [String: Any] {
    ["id": server.id, "name": server.name ?? NSNull(), "added": Int(server.added.timeIntervalSince1970 * 1000)]
  }

  private func call(_ name: String) {
    let relay = self.relay
    let field = { (body: Data, name: String) in ((try? JSONSerialization.jsonObject(with: body)) as? [String: Any])?[name] as? String }
    switch (request.method, name) {
    case ("GET", "state"):
      // A Murmur that no longer knows this device, let go of: said until a Murmur is opened or added.
      let removed: Any = relay.removed.map { ["name": $0.name ?? NSNull()] as [String: Any] } ?? NSNull()
      respond(json: [
        "app": ["platform": relay.app.platform, "device": relay.app.device, "version": relay.app.version],
        "murmur": relay.saved.map { Self.json($0) as Any } ?? NSNull(),
        "murmurs": relay.all.map(Self.json),
        "reach": relay.reach.map { $0.rawValue as Any } ?? NSNull(),
        "removed": removed,
      ])

    case ("POST", "pair"):
      readBody { body in
        guard let code = Code(field(body, "code") ?? "") else { return self.respond(json: ["error": "invalid"], status: 422) }
        relay.pair(code) { result in
          switch result {
          case .success(let server): self.respond(json: ["ok": true, "id": server.id])
          case .failure(let error): self.respond(json: ["error": error.rawValue], status: 422)
          }
        }
      }

    case ("POST", "open"):
      readBody { body in
        guard let id = field(body, "id"), relay.turn(to: id) else { return self.respond(404, "Not Found") }
        self.respond(json: ["ok": true])
      }

    case ("POST", "forget"):
      readBody { body in
        relay.forget(field(body, "id"))
        self.respond(json: ["ok": true])
      }

    default:
      respond(404, "Not Found")
    }
  }
}

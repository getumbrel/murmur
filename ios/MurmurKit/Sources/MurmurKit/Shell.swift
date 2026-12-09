// The app's own page, and the little it asks of the relay.
//
// Before a Murmur is chosen, and when the chosen one can't be reached with
// nothing kept, there is no Murmur to show. The page that stands in is built
// from the web app's own parts (src/features/native/, `npm run ios:shell`),
// bundled with the app and served here under /__app/. It finds a Murmur, or
// takes an address, through these calls:
//
//   GET  /__app/api/state    → {app, server, reach}: reach is why the page is here in Murmur's place
//                              ("unreachable", "local-network-denied", "identity-changed"), or null
//   POST /__app/api/find     → {found, denied}: Murmurs on this network
//   POST /__app/api/probe    {address} → {found} or 422 {error}
//   POST /__app/api/connect  {origin}  → {ok} or 422 {error}: this device's Murmur from now on
//   POST /__app/api/forget   → {ok}
//
// A page opened at /__app/ asks to change which Murmur this device opens;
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
      return respond(200, "OK", type: file.type, headers: [.init("Cache-Control", rest.hasPrefix("/assets/") ? "public, max-age=31536000, immutable" : "no-cache")], body: file.data)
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
    guard let root = relay.shell?.standardizedFileURL else { return nil }
    let decoded = path.removingPercentEncoding ?? path
    let file = root.appendingPathComponent(decoded).standardizedFileURL
    guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else { return nil }
    return KeptStore.File(type: Self.types[file.pathExtension.lowercased()] ?? "application/octet-stream", data: data)
  }

  // ── The API ───────────────────────────────────────────────────────────────

  private static func json(_ found: Found) -> [String: Any] {
    ["origin": found.origin, "host": found.host, "where": found.where.rawValue, "signIn": found.signIn]
  }

  private static func error(_ result: Probe.Result?) -> String {
    switch result {
    case nil: "invalid"
    case .hermes: "hermes"
    case .other: "not-murmur"
    case .denied: "local-network-denied"
    case .unreachable, .murmur: "unreachable"
    }
  }

  private func call(_ name: String) {
    let relay = self.relay
    let queue = relay.queue
    switch (request.method, name) {
    case ("GET", "state"):
      // (`anywhere`: it can be reached away from home too, and the page may say so.)
      let server: Any = relay.saved.map { ["origin": $0.upstream.origin, "host": $0.host, "where": $0.where.rawValue, "anywhere": $0.remote != nil && relay.carrier != nil] } ?? NSNull()
      respond(json: [
        "app": ["platform": relay.app.platform, "device": relay.app.device, "version": relay.app.version],
        "server": server,
        "reach": relay.reach.map { $0.rawValue as Any } ?? NSNull(),
      ])

    case ("POST", "find"):
      Task {
        let result = await Discovery.find()
        queue.async {
          self.respond(json: ["found": result.found.map(Self.json), "denied": result.denied])
          relay.looked()
        }
      }

    case ("POST", "probe"):
      readBody { body in
        let address = ((try? JSONSerialization.jsonObject(with: body)) as? [String: Any])?["address"] as? String ?? ""
        // A code from a Murmur's Settings (Anywhere › Add a phone) instead of an address: it's shown to that Murmur, once.
        if let code = Code(address) {
          return relay.introduce(code) { result in
            defer { relay.looked() }
            switch result {
            case .success(let found): self.respond(json: ["found": Self.json(found)])
            case .failure(let error): self.respond(json: ["error": error.rawValue], status: 422)
            }
          }
        }
        Task {
          let result = await Probe.look(typed: address)
          queue.async {
            defer { relay.looked() }
            if case .murmur(let found) = result { return self.respond(json: ["found": Self.json(found)]) }
            self.respond(json: ["error": Self.error(result)], status: 422)
          }
        }
      }

    case ("POST", "connect"):
      readBody { body in
        let origin = ((try? JSONSerialization.jsonObject(with: body)) as? [String: Any])?["origin"] as? String ?? ""
        guard let upstream = Upstream(origin: origin) else { return self.respond(json: ["error": "invalid"], status: 422) }
        // One a code just led to has already let this device in: there's nothing more to ask it.
        if let found = relay.introduced[upstream.origin] {
          relay.introduced = [:]
          relay.connect(found)
          return self.respond(json: ["ok": true])
        }
        Task {
          // Looked at again, so what's saved is what answers now.
          let result = await Probe.look(upstream)
          queue.async {
            guard case .murmur(let found) = result else { return self.respond(json: ["error": Self.error(result)], status: 422) }
            relay.connect(found)
            self.respond(json: ["ok": true])
          }
        }
      }

    case ("POST", "forget"):
      relay.forget()
      respond(json: ["ok": true])

    default:
      respond(404, "Not Found")
    }
  }
}

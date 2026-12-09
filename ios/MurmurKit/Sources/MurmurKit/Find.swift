// Finding a Murmur to open: telling whether an address is one, and looking
// for one on the network this device is on.

import Foundation
import dnssd

/// Where a Murmur runs, as far as the words on screen care.
public enum Where: String, Codable, Sendable {
  /// On an Umbrel, behind umbrelOS's own sign-in.
  case umbrel
  /// Anywhere else.
  case network
  /// One a code led to, reached from anywhere and never by an address on a network (Anywhere.swift).
  case anywhere
}

/// A Murmur that answered.
public struct Found: Codable, Hashable, Sendable {
  public let upstream: Upstream
  public let `where`: Where
  /// It asks for a sign-in before it opens: umbrelOS's, or Murmur's own password.
  public let signIn: Bool
  /// The one authority whose certificates it's trusted by: an Umbrel's own (Trust.swift). Nil for the device's usual trust.
  public let anchor: Data?
  /// Where it is from anywhere, when a code led to it.
  public let remote: Remote?

  public init(upstream: Upstream, where: Where, signIn: Bool, anchor: Data? = nil, remote: Remote? = nil) {
    self.upstream = upstream
    self.where = `where`
    self.signIn = signIn
    self.anchor = anchor
    self.remote = remote
  }

  public var origin: String { upstream.origin }
  /// What to show for it: the name people know it by, with its port only when that says something.
  public var host: String {
    let usual: Set<UInt16> = [80, 443, Address.umbrelPort, Address.standalonePort]
    return usual.contains(upstream.port) ? upstream.host : upstream.authority
  }
}

public enum Probe {
  public enum Result: Equatable, Sendable {
    case murmur(Found)
    /// A Hermes dashboard itself: what Murmur talks to, not Murmur.
    case hermes
    /// Something answered that's neither.
    case other
    case unreachable
    case denied
  }

  private static let queue = DispatchQueue(label: "murmur.probe", attributes: .concurrent)

  /// Whether a Murmur answers at that origin. Sends it nothing of anyone's.
  /// A Murmur on an Umbrel is found at its HTTPS, trusted by the Umbrel's own authority, wherever that works.
  public static func look(_ upstream: Upstream, timeout: TimeInterval = 4) async -> Result {
    let first = await examine(upstream, trusting: nil, timeout: timeout)
    if upstream.secure {
      // An https address the device doesn't trust may be an Umbrel's own: asked again on the authority it names.
      guard first == .unreachable, let anchor = await Trust.authority(of: upstream.host) else { return first }
      return await examine(upstream, trusting: anchor, timeout: timeout)
    }
    guard case .murmur(let found) = first, found.where == .umbrel, let anchor = await Trust.authority(of: upstream.host) else { return first }
    // The same port answers both ways on umbrelOS. If its HTTPS doesn't hold up, plain is what there is.
    let secure = Upstream(secure: true, host: upstream.host, port: upstream.port)
    if case .murmur(let better) = await examine(secure, trusting: anchor, timeout: timeout) { return .murmur(better) }
    return first
  }

  private static func examine(_ upstream: Upstream, trusting anchor: Data?, timeout: TimeInterval) async -> Result {
    // The smallest thing Murmur's server answers (server/access.ts).
    switch await Ask.get(upstream, "/murmur/session", trusting: anchor, queue: queue, timeout: timeout) {
    case .failure(.denied):
      return .denied
    case .failure(.unreachable), .failure(.untrusted):
      return .unreachable
    case .success(let answer):
      if answer.status == 200, answer.isJSON, let json = answer.json, let required = json["required"] as? Bool, json["signedIn"] is Bool {
        return .murmur(Found(upstream: upstream, where: anchor == nil ? .network : .umbrel, signIn: required, anchor: anchor))
      }
      // Something in front of it wants a sign-in first. umbrelOS's sends people to its own page, naming the app.
      let location = answer.head["Location"] ?? ""
      let umbrel = (300..<400).contains(answer.status) && location.contains("/app-auth") && location.contains("app=murmur")
      if umbrel || [301, 302, 303, 307, 308, 401, 403].contains(answer.status) {
        // Sign-in proxies let an installed app's manifest through (umbrel/murmur/docker-compose.yml), and it says whose it is.
        if case .success(let manifest) = await Ask.get(upstream, "/manifest.webmanifest", trusting: anchor, queue: queue, timeout: timeout),
          manifest.status == 200, manifest.json?["name"] as? String == "Murmur"
        {
          return .murmur(Found(upstream: upstream, where: umbrel ? .umbrel : .network, signIn: true, anchor: anchor))
        }
        if umbrel { return .murmur(Found(upstream: upstream, where: .umbrel, signIn: true, anchor: anchor)) }
      }
      if case .success(let status) = await Ask.get(upstream, "/api/status", trusting: anchor, queue: queue, timeout: timeout),
        status.status == 200, status.isJSON, status.json?["gateway_state"] != nil
      {
        return .hermes
      }
      return .other
    }
  }

  /// What someone typed, tried at each place it could mean. Nil when it isn't an address.
  /// The first Murmur to answer is the answer: the other places aren't waited for.
  public static func look(typed: String) async -> Result? {
    let candidates = Address.candidates(typed)
    guard !candidates.isEmpty else { return nil }
    return await withTaskGroup(of: Result.self) { group in
      for upstream in candidates {
        group.addTask { await look(upstream) }
      }
      var results: [Result] = []
      for await result in group {
        if case .murmur = result {
          group.cancelAll()
          return result
        }
        results.append(result)
      }
      // No Murmur anywhere: the most telling thing that did answer.
      for telling in [Result.hermes, .other, .denied] where results.contains(telling) { return telling }
      return .unreachable
    }
  }
}

public enum Discovery {
  public struct Result: Sendable {
    public var found: [Found]
    /// iOS's Local Network permission is off, so there was nowhere to look.
    public var denied: Bool
  }

  /// More places to look, as `MURMUR_FIND` lists them (comma-separated addresses): for development.
  static var extra: [Upstream] {
    (ProcessInfo.processInfo.environment["MURMUR_FIND"] ?? "").replacingOccurrences(of: "only:", with: "").split(separator: ",").flatMap { Address.candidates(String($0)).prefix(1) }
  }

  /// `MURMUR_FIND=only:…` looks there and nowhere else (no Umbrels on the network, not the usual name): for development,
  /// to see what a look that finds nothing looks like (`only:` alone), or one Murmur on a network that has others.
  static var only: Bool { ProcessInfo.processInfo.environment["MURMUR_FIND"]?.hasPrefix("only:") == true }

  /// What a look has turned up so far, as each place answers.
  private actor Finds {
    private var results: [Probe.Result] = []
    private var browseDenied = false

    func add(_ result: Probe.Result) { results.append(result) }
    func denied() { browseDenied = true }

    var result: Result {
      var found: [Found] = []
      for case .murmur(let murmur) in results where !found.contains(murmur) { found.append(murmur) }
      // In the same order each time, whichever answered first.
      found.sort { $0.upstream.origin < $1.upstream.origin }
      return Result(found: found, denied: found.isEmpty && (browseDenied || results.contains(.denied)))
    }
  }

  /// Looks for Murmurs on this network: on every Umbrel that says it's here, and on the name most Umbrels go by.
  /// It answers with whatever it has when the time is up: one slow or sleeping device doesn't keep the rest waiting.
  public static func find(for seconds: TimeInterval = 3.5) async -> Result {
    let finds = Finds()
    let at = { (host: String) in Upstream(secure: false, host: host, port: Address.umbrelPort) }
    let first = only || extra.contains(at("umbrel.local")) ? extra : extra + [at("umbrel.local")]
    let look = { (candidates: [Upstream]) in
      await withTaskGroup(of: Void.self) { group in
        for upstream in candidates {
          group.addTask { await finds.add(await Probe.look(upstream, timeout: min(seconds, 2.5))) }
        }
      }
    }
    let search = Task {
      // The usual name is tried while Umbrels are still answering the call, so the common case isn't kept waiting.
      async let usual: Void = look(first)
      let (hosts, denied) = only ? ([], false) : await Browser.umbrels(for: min(seconds, 1.5))
      if denied { await finds.denied() }
      await look(hosts.map(at).filter { !first.contains($0) })
      await usual
    }
    await withTaskGroup(of: Void.self) { group in
      group.addTask { await search.value }
      group.addTask { try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) }
      await group.next()
      group.cancelAll()
    }
    return await finds.result
  }
}

/// Umbrels saying they're here: umbrelOS advertises `_umbrel._tcp` over mDNS, and resolving one gives the name to reach it by.
private final class Browser {
  private static let queue = DispatchQueue(label: "murmur.browse")
  private var refs: [DNSServiceRef] = []
  private var hosts: [String] = []
  private var denied = false

  static func umbrels(for seconds: TimeInterval) async -> (hosts: [String], denied: Bool) {
    await withCheckedContinuation { continuation in
      queue.async {
        let browser = Browser()
        let context = Unmanaged.passRetained(browser)
        var ref: DNSServiceRef?
        let error = DNSServiceBrowse(&ref, 0, 0, "_umbrel._tcp", nil, { _, flags, interface, error, name, type, domain, context in
          guard let context, let name, let type, let domain else { return }
          let browser = Unmanaged<Browser>.fromOpaque(context).takeUnretainedValue()
          guard error == kDNSServiceErr_NoError else {
            browser.denied = browser.denied || error == kDNSServiceErr_PolicyDenied
            return
          }
          guard flags & kDNSServiceFlagsAdd != 0 else { return }
          var resolve: DNSServiceRef?
          let started = DNSServiceResolve(&resolve, 0, interface, name, type, domain, { _, _, _, error, _, target, _, _, _, context in
            guard error == kDNSServiceErr_NoError, let context, let target else { return }
            let browser = Unmanaged<Browser>.fromOpaque(context).takeUnretainedValue()
            // "umbrel.local.": the name, without the dot that ends it.
            var host = String(cString: target).lowercased()
            if host.hasSuffix(".") { host.removeLast() }
            if !host.isEmpty, !browser.hosts.contains(host) { browser.hosts.append(host) }
          }, context)
          if started == kDNSServiceErr_NoError, let resolve {
            DNSServiceSetDispatchQueue(resolve, Browser.queue)
            browser.refs.append(resolve)
          }
        }, context.toOpaque())
        if error == kDNSServiceErr_NoError, let ref {
          DNSServiceSetDispatchQueue(ref, queue)
          browser.refs.append(ref)
        } else {
          browser.denied = error == kDNSServiceErr_PolicyDenied
        }
        queue.asyncAfter(deadline: .now() + seconds) {
          for ref in browser.refs { DNSServiceRefDeallocate(ref) }
          context.release()
          continuation.resume(returning: (browser.hosts, browser.denied))
        }
      }
    }
  }
}

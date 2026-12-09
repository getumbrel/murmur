// Trusting an Umbrel's own certificate.
//
// umbrelOS serves itself and its apps over HTTPS as well as plain http, with a
// certificate from an authority of its own that each Umbrel makes for itself
// (umbreld's lan-ingress). No phone trusts that authority by default. So when
// the app connects to a Murmur on an Umbrel, it asks the Umbrel for its
// authority once, remembers it for that Umbrel alone, and from then on reaches
// Murmur over HTTPS, accepting only certificates that authority issued: the
// person's sign-in and chats never cross the Wi-Fi in the clear. It's never
// installed for the rest of the device, and never trusted for anything else.
// The umbrelOS iPhone app does the same.
//
// The first asking is on trust: it happens over plain http, at the moment the
// person chooses that Umbrel on their own network. After that, an Umbrel whose
// certificate doesn't come from the remembered authority is not their Umbrel,
// and gets no answer.

import Foundation
import Security

public enum Trust {
  /// Whether a server's certificates were issued by that authority and are good for a server right now.
  /// The address isn't part of it: an Umbrel is reached by many (a name, an address, over Tailscale), and it's the authority that says whose it is.
  public static func holds(_ trust: SecTrust, anchor: Data) -> Bool {
    guard let authority = SecCertificateCreateWithData(nil, anchor as CFData) else { return false }
    SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, nil))
    SecTrustSetAnchorCertificates(trust, [authority] as CFArray)
    SecTrustSetAnchorCertificatesOnly(trust, true)
    return SecTrustEvaluateWithError(trust, nil)
  }

  /// The certificate inside a PEM block, or nil when it isn't one.
  static func certificate(pem: String) -> Data? {
    guard let begin = pem.range(of: "-----BEGIN CERTIFICATE-----"), let end = pem.range(of: "-----END CERTIFICATE-----"), begin.upperBound <= end.lowerBound,
      let data = Data(base64Encoded: String(pem[begin.upperBound..<end.lowerBound]), options: .ignoreUnknownCharacters),
      SecCertificateCreateWithData(nil, data as CFData) != nil
    else { return nil }
    return data
  }

  /// Where an Umbrel says what its authority is (umbrelOS's `system.localHttpsIdentity`, public, on its own page's port).
  static var port: UInt16 = 80
  private static let queue = DispatchQueue(label: "murmur.trust")

  /// The authority an Umbrel issues its certificates from, as it says so itself. Nil for anything that isn't an Umbrel with HTTPS.
  static func authority(of host: String, timeout: TimeInterval = 3) async -> Data? {
    let umbrel = Upstream(secure: false, host: host, port: port)
    guard case .success(let answer) = await Ask.get(umbrel, "/trpc/system.localHttpsIdentity", queue: queue, timeout: timeout), answer.status == 200,
      let pem = ((answer.json?["result"] as? [String: Any])?["data"] as? [String: Any])?["caCertificate"] as? String
    else { return nil }
    return certificate(pem: pem)
  }
}

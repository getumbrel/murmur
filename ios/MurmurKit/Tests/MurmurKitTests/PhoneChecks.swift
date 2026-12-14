// A press belongs to exactly what was shown, even across replacements and a change of sign-in.
import CryptoKit
import XCTest
@testable import MurmurKit

final class PhoneChecks: XCTestCase {
  let key = "GaacFopSvkYJZUPwOkndbtxDH6PlNs3R2Xr8DtqE480"
  let q = "xgAqDuzF89gvhelM5ebOVw"
  let first = Data(repeating: 1, count: 16).base64url
  let second = Data(repeating: 2, count: 16).base64url
  let ms = (Int64(Date().timeIntervalSince1970) + 180) * 1000

  func asking(_ words: String = "ls", key other: String? = nil, offer: Bool = true) throws -> WorkState {
    var ask: [String: Any] = ["key": other ?? key, "words": words]
    if offer { ask["answers"] = ["once", "deny"] }
    return try XCTUnwrap(WorkState(page: ["state": "asking", "ask": ask, "rev": 42, "q": q]))
  }

  func testOfferAndIdentity() throws {
    let a = try asking()
    let receipt = try XCTUnwrap(a.local?.ask?.receipt)
    XCTAssertTrue(LivePress.allow.matches(a, detail: a.local, receipt: receipt, now: Date()))
    for item in try [asking(key: "different"), asking("pwd"), asking(offer: false)] {
      XCTAssertFalse(LivePress.allow.matches(item, detail: item.local, receipt: receipt, now: Date()))
    }
    for words in ["echo café", "echo  example", "echo example?", "echo ... more", String(repeating: "x", count: 41),
      "echo\nexample", String(repeating: "x", count: 91), "echo [REDACTED]", "OK", " ls", "ls "] {
      XCTAssertFalse(try asking(words).local?.ask?.offersAnswers == true, words)
    }
    XCTAssertFalse(try asking(key: "example").local?.ask?.offersAnswers == true)
  }

  func testReplacement() throws {
    func wait(_ id: String) throws -> WorkState {
      try XCTUnwrap(WorkState(page: ["state": "waiting", "until": ms, "rev": 1, "wait": ["id": id, "now": false] as [String: Any]]))
    }
    let a = try wait(first), b = try wait(second)
    let receipt = try XCTUnwrap(a.waitReceipt)
    XCTAssertNotEqual(a, b)
    XCTAssertFalse(LivePress.now.matches(a, detail: a.local, receipt: receipt, now: Date()))
    XCTAssertTrue(LivePress.cancel.matches(a, detail: a.local, receipt: receipt, now: Date()))
    XCTAssertFalse(LivePress.cancel.matches(b, detail: b.local, receipt: receipt, now: Date()))
    XCTAssertFalse(LivePress.cancel.matches(a, detail: a.local, receipt: receipt, now: try XCTUnwrap(a.deadline)))
  }

  func testSealedIdentity() throws {
    let bytes = Data(repeating: 3, count: 32)
    for (raw, expected) in [(#"{"v":1,"wait":{"id":"\#(first)"}}"#, [true, true]),
      (#"{"v":1,"wait":{"id":"\#(first)","now":false}}"#, [false, true]),
      (#"{"v":1}"#, [false, false]), (#"{"v":1,"wait":{"id":"A","now":false}}"#, [false, false])] {
      var w = try XCTUnwrap(WorkState(page: ["state": "waiting", "rev": 2, "until": ms]))
      w.sealed = try AES.GCM.seal(Data(raw.utf8), using: SymmetricKey(data: bytes),
        authenticating: Data("murmur-live-1 waiting".utf8)).combined!.base64url
      let detail = try XCTUnwrap(w.detail(key: bytes))
      XCTAssertEqual([LivePress.now, .cancel].map { $0.matches(w, detail: detail, receipt: first, now: Date()) }, expected)
      XCTAssertFalse(LivePress.cancel.matches(w, detail: detail, receipt: String(ms), now: Date()))
    }
  }

  func testRoundedWaitCannotFindAnother() async throws {
    let a = try Upstairs()
    defer { a.stop() }
    let replacement = ms + 987
    a.answer { _ in (200, [], #"{"held":[{"chat":"x","at":\#(replacement),"id":"B"}]}"#) }
    let relay = try relay(to: a)
    var old = WorkState(.waiting)
    old.until = ms / 1000
    _ = await relay.press(.cancel, for: Self.murmurID, tag: "murmur:chat:x", hermes: "h",
      state: old, detail: nil, receipt: String(ms))
    XCTAssertTrue(a.requests.isEmpty)
  }

  func testNoFallbackToSignedOutPage() async throws {
    let a = try Upstairs(), b = try Upstairs()
    defer { a.stop(); b.stop() }
    let relay = try relay(to: a)
    let id = String(repeating: "b2", count: 32)
    relay.direct.place(id, at: b.upstream)
    relay.queue.sync { relay.open(Server(remote: Remote(id: id, port: b.port))) }
    _ = await Page(relay: relay).open("/", [.init("Cookie", "murmur_session=fixture")])
    _ = await Page(relay: relay).open("/")
    let count = b.requests.count
    let w = try asking()
    for target in [id, String(repeating: "fa", count: 32)] {
      _ = await relay.press(.allow, for: target, tag: "murmur:chat:x", hermes: "h",
        state: w, detail: w.local, receipt: try XCTUnwrap(w.local?.ask?.receipt), cookies: nil)
    }
    XCTAssertEqual(b.requests.count, count)
    XCTAssertTrue(a.requests.isEmpty)
  }
}

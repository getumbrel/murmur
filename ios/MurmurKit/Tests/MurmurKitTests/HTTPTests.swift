import XCTest
@testable import MurmurKit

final class HTTPTests: XCTestCase {
  func testReadsAHeadAndWhatFollows() throws {
    let data = Data("POST /hermes/api/x?y=1 HTTP/1.1\r\nHost: 127.0.0.1:28687\r\nCookie: a=1; murmur_app=s\r\nSet-Cookie: one\r\nset-cookie: two\r\n\r\nbody".utf8)
    guard case .head(let head, let rest) = HTTPHead.parse(data) else { return XCTFail("no head") }
    XCTAssertEqual(head.method, "POST")
    XCTAssertEqual(head.target, "/hermes/api/x?y=1")
    XCTAssertEqual(head.path, "/hermes/api/x")
    XCTAssertEqual(head["host"], "127.0.0.1:28687")
    XCTAssertEqual(head.all("Set-Cookie"), ["one", "two"])
    XCTAssertEqual(String(decoding: rest, as: UTF8.self), "body")
    XCTAssertEqual(HTTPHead.parse(head.serialized + rest), .head(head, rest: rest))
  }

  func testWaitsForAWholeHeadAndRefusesWhatIsNotOne() {
    XCTAssertEqual(HTTPHead.parse(Data("GET / HTTP/1.1\r\nHost: x\r\n".utf8)), .incomplete)
    XCTAssertEqual(HTTPHead.parse(Data("nonsense\r\n\r\n".utf8)), .malformed)
    // A space before the colon is how one server is made to read a request differently from another.
    XCTAssertEqual(HTTPHead.parse(Data("GET / HTTP/1.1\r\nTransfer-Encoding : chunked\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data(repeating: 0x61, count: HTTPHead.limit + 1)), .malformed)
  }

  func testSetReplacesEveryHeaderOfAName() {
    var head = HTTPHead(startLine: "GET / HTTP/1.1", headers: [.init("Connection", "keep-alive"), .init("Host", "a"), .init("connection", "x")])
    head.set("Connection", "close")
    XCTAssertEqual(head.headers, [.init("Connection", "close"), .init("Host", "a")])
    XCTAssertTrue(head.lists("connection", "CLOSE"))
  }

  func testKnowsWhereABodyEnds() {
    let ok = { (headers: [HTTPHead.Header]) in HTTPHead.response(200, "OK", headers) }
    XCTAssertEqual(BodyFraming.response(ok([.init("Content-Length", "12")]), to: "GET"), .length(12))
    XCTAssertEqual(BodyFraming.response(ok([.init("Content-Length", "12")]), to: "HEAD"), BodyFraming.none)
    XCTAssertEqual(BodyFraming.response(ok([.init("Transfer-Encoding", "gzip, chunked"), .init("Content-Length", "12")]), to: "GET"), .chunked)
    XCTAssertEqual(BodyFraming.response(ok([]), to: "GET"), .untilClose)
    XCTAssertEqual(BodyFraming.response(HTTPHead.response(304, "Not Modified", [.init("Content-Length", "12")]), to: "GET"), BodyFraming.none)

    var length = BodyTracker(.length(5))
    XCTAssertEqual(length.consume(Data("abc".utf8)), Data("abc".utf8))
    XCTAssertFalse(length.finished)
    XCTAssertEqual(length.consume(Data("defgh".utf8)), Data("de".utf8))
    XCTAssertTrue(length.finished)
  }

  func testFollowsChunksHoweverTheyAreCut() {
    let wire = Data("4;ext=1\r\nWiki\r\n6\r\npedia \r\nE\r\nin \r\n\r\nchunks.\r\n0\r\nTrailer: 1\r\n\r\n".utf8)
    for size in [1, 2, 3, 7, wire.count] {
      var tracker = BodyTracker(.chunked)
      var body = Data()
      var offset = 0
      while offset < wire.count {
        XCTAssertFalse(tracker.finished, "ended early, cut every \(size)")
        body.append(tracker.consume(wire.subdata(in: offset..<min(offset + size, wire.count))))
        offset += size
      }
      XCTAssertTrue(tracker.finished, "cut every \(size)")
      XCTAssertEqual(String(decoding: body, as: UTF8.self), "Wikipedia in \r\n\r\nchunks.")
    }
    var bad = BodyTracker(.chunked)
    bad.consume(Data("zz\r\n".utf8))
    XCTAssertTrue(bad.malformed)
  }

  func testReadsCookies() {
    XCTAssertEqual(Cookies.pairs("a=1; murmur_app=s=; b").map(\.name), ["a", "murmur_app"])
    XCTAssertEqual(Cookies.header(Cookies.pairs("a=1;  b=2=3")), "a=1; b=2=3")
    let cookie = Cookies.parse(setCookie: "murmur_session=1.x; Path=/; Domain=umbrel.local; HttpOnly; Secure; SameSite=Lax")
    XCTAssertEqual(cookie?.name, "murmur_session")
    XCTAssertEqual(cookie?.value, "1.x")
    XCTAssertEqual(cookie?.attributes, ["Path=/", "Domain=umbrel.local", "HttpOnly", "Secure", "SameSite=Lax"])
  }

  func testStrictHTTPParsingRejectsSmugglingAndMalformedHeads() {
    // Bare CR or bare LF inside head
    XCTAssertEqual(HTTPHead.parse(Data("GET / HTTP/1.1\nHost: 127.0.0.1\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data("GET / HTTP/1.1\rHost: 127.0.0.1\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data("GET / HTTP/1.1\r\nHost: a\nEvil: b\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data("GET / HTTP/1.1\r\nHost: a\rEvil: b\r\n\r\n".utf8)), .malformed)
    // Invalid header name tokens (RFC 9110 tchar)
    XCTAssertEqual(HTTPHead.parse(Data("GET / HTTP/1.1\r\nBad(Name): 1\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data("GET / HTTP/1.1\r\nBad\tName: 1\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data("GET / HTTP/1.1\r\n Obs-Fold: 1\r\n\r\n".utf8)), .malformed)
    // Malformed start-lines
    XCTAssertEqual(HTTPHead.parse(Data("GET /\r\nHost: x\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data("GET / HTTP/2.0\r\nHost: x\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data("GET  / HTTP/1.1\r\nHost: x\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data("GET /a b HTTP/1.1\r\nHost: x\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data("HTTP/1.1 999 Bad\r\n\r\n".utf8)), .malformed)
    // Duplicate Host
    XCTAssertEqual(HTTPHead.parse(Data("GET / HTTP/1.1\r\nHost: a\r\nHost: b\r\n\r\n".utf8)), .malformed)
    // Conflicting, duplicate, or signed Content-Length
    XCTAssertEqual(HTTPHead.parse(Data("POST / HTTP/1.1\r\nHost: a\r\nContent-Length: 5\r\nContent-Length: 10\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data("POST / HTTP/1.1\r\nHost: a\r\nContent-Length: 5\r\nContent-Length: 5\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data("HTTP/1.1 200 OK\r\nContent-Length: 5\r\nContent-Length: 10\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data("HTTP/1.1 200 OK\r\nContent-Length: 5, 10\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data("POST / HTTP/1.1\r\nHost: a\r\nContent-Length: +5\r\n\r\n".utf8)), .malformed)
    XCTAssertEqual(HTTPHead.parse(Data("POST / HTTP/1.1\r\nHost: a\r\nContent-Length: -1\r\n\r\n".utf8)), .malformed)
    // Safe method property on empty/whitespace startLine (no [0] crash)
    XCTAssertEqual(HTTPHead(startLine: "").method, "")
    XCTAssertEqual(HTTPHead(startLine: "   ").method, "")
  }

  func testTransferEncodingPrecedenceAndChunkedHardening() {
    let ok = { (headers: [HTTPHead.Header]) in HTTPHead.response(200, "OK", headers) }
    // Transfer-Encoding overrides Content-Length; chunked must be final coding.
    XCTAssertEqual(BodyFraming.response(ok([.init("Transfer-Encoding", "chunked, gzip"), .init("Content-Length", "12")]), to: "GET"), .untilClose)
    XCTAssertEqual(BodyFraming.response(ok([.init("Transfer-Encoding", "gzip"), .init("Content-Length", "12")]), to: "GET"), .untilClose)
    XCTAssertEqual(BodyFraming.response(ok([.init("Content-Length", "+12")]), to: "GET"), .untilClose)

    // Reject +N, -0, leading space, bare LF, and invalid data CRLF in chunked framing.
    for badChunk in ["+4\r\nWiki\r\n0\r\n\r\n", "-0\r\n\r\n", " 4\r\nWiki\r\n0\r\n\r\n", "4\nWiki\r\n0\r\n\r\n", "4\r\nWikiXX0\r\n\r\n"] {
      var tracker = BodyTracker(.chunked)
      _ = tracker.consume(Data(badChunk.utf8))
      XCTAssertTrue(tracker.malformed, badChunk)
      XCTAssertTrue(tracker.finished, badChunk)
    }

    // Cap single trailer line at 8 KB to prevent OOM.
    var longLine = BodyTracker(.chunked)
    _ = longLine.consume(Data("0\r\n".utf8))
    _ = longLine.consume(Data(repeating: 0x41, count: BodyTracker.maxTrailerLine + 16))
    XCTAssertTrue(longLine.malformed)
    XCTAssertTrue(longLine.finished)

    // Cap total trailer bytes at 64 KB to prevent OOM across many short trailer lines.
    var manyLines = BodyTracker(.chunked)
    _ = manyLines.consume(Data("0\r\n".utf8))
    let line = Data(("X-Pad: " + String(repeating: "a", count: 1000) + "\r\n").utf8)
    for _ in 0..<70 {
      _ = manyLines.consume(line)
      if manyLines.malformed { break }
    }
    XCTAssertTrue(manyLines.malformed)
    XCTAssertTrue(manyLines.finished)

    // Exact consumed byte count truncates excess trailing data.
    var len = BodyTracker(.length(5))
    let res = len.consumeCounting(Data("helloTRAILING".utf8))
    XCTAssertEqual(res.body, Data("hello".utf8))
    XCTAssertEqual(res.consumed, 5)
    XCTAssertTrue(len.finished)
  }
}

final class UpstreamTests: XCTestCase {
  func testAnOriginRoundTrips() {
    XCTAssertEqual(Upstream(origin: "http://umbrel.local:18793")?.origin, "http://umbrel.local:18793")
    XCTAssertEqual(Upstream(origin: "HTTPS://Murmur.Example.com:443/")?.origin, "https://murmur.example.com")
    XCTAssertEqual(Upstream(origin: "http://[fd00::1]:3000")?.authority, "[fd00::1]:3000")
    XCTAssertNil(Upstream(origin: "http://umbrel.local/path"))
    XCTAssertNil(Upstream(origin: "umbrel.local"))
  }
}

final class BuildTests: XCTestCase {
  func testReadsABuildOutOfTheWorker() {
    let worker = "// comment\nconst SHELL = {\"version\":\"e663cb5341de\",\"files\":[\"/assets/a-1.js\",\"/icon.svg\"]}\n\nconst KEPT = 'murmur-app-'\n"
    XCTAssertEqual(Build.read(worker: worker), Build(version: "e663cb5341de", files: ["/assets/a-1.js", "/icon.svg"]))
    XCTAssertNil(Build.read(worker: "const SHELL = null\n"))
    XCTAssertNil(Build.read(worker: "const SHELL = {\"version\":\"../x\",\"files\":[]}\n"))
    XCTAssertNil(Build.read(worker: "const SHELL = {\"version\":\"v\",\"files\":[\"/../etc/passwd\"]}\n"))
  }

  func testRejectsUnsafePathsVersionsAndOversizedFileLists() {
    // Reject CRLF, query, fragment, backslash, API/relay prefixes, spaces, non-ASCII, and >500 files.
    let badPaths = [
      "/assets/a.js\r\nEvil: 1",
      "/assets/a.js?x=1",
      "/assets/a.js#frag",
      "/assets\\a.js",
      "/assets/a b.js",
      "//evil.example/a.js",
      "/murmur/session",
      "/MURMUR/anywhere/pair",
      "/hermes/api/sessions",
      "/__app/api/state",
      "/%5f%5fapp/enter",
      "/assets/%2e%2e/secret",
    ]
    for path in badPaths {
      let encoded = try! JSONSerialization.data(withJSONObject: ["version": "v1", "files": [path]])
      let worker = "const SHELL = \(String(decoding: encoded, as: UTF8.self))\n"
      XCTAssertNil(Build.read(worker: worker), "should reject path: \(path)")
    }
    // Non-ASCII version or version > 64 chars rejected
    XCTAssertNil(Build.read(worker: "const SHELL = {\"version\":\"v1é\",\"files\":[]}\n"))
    XCTAssertNil(Build.read(worker: "const SHELL = {\"version\":\"\(String(repeating: "a", count: 65))\",\"files\":[]}\n"))
    // >500 files rejected
    let tooMany = (0...Build.maxFiles).map { "/assets/f-\($0).js" }
    let bigJSON = try! JSONSerialization.data(withJSONObject: ["version": "v1", "files": tooMany])
    XCTAssertNil(Build.read(worker: "const SHELL = \(String(decoding: bigJSON, as: UTF8.self))\n"))
  }

  func testReadsAndValidatesShellManifestJSON() {
    let shaA = Build.sha256Hex(Data("app()".utf8))
    let shaPage = Build.sha256Hex(Data("<!doctype html>".utf8))
    let raw = #"{"version":"abc_123-def","files":[{"path":"/assets/app.js","sha256":"\#(shaA)"},{"path":"/index.html","sha256":"\#(shaPage)"}]}"#
    let build = Build.read(manifest: Data(raw.utf8))
    XCTAssertEqual(build?.version, "abc_123-def")
    // /index.html is excluded from `files` (fetched last) while keeping its expected SHA-256 in `hashes`.
    XCTAssertEqual(build?.files, ["/assets/app.js"])
    XCTAssertEqual(build?.hashes["/assets/app.js"], shaA)
    XCTAssertEqual(build?.hashes["/index.html"], shaPage)

    // Rejects invalid sha256 or API paths in shell.json
    XCTAssertNil(Build.read(manifest: Data(#"{"version":"v1","files":[{"path":"/assets/a.js","sha256":"not-hex"}]}"#.utf8)))
    XCTAssertNil(Build.read(manifest: Data(#"{"version":"v1","files":[{"path":"/hermes/api/x","sha256":"\#(shaA)"}]}"#.utf8)))
    XCTAssertNil(Build.read(manifest: Data(#"{"version":"v1","files":[{"path":"/assets/a.js","sha256":"\#(shaA)"},{"path":"/assets/a.js","sha256":"\#(shaPage)"}]}"#.utf8)))
  }
}

final class HeadBytesTests: XCTestCase {
  func testAHeadIsWrittenBackByteForByte() {
    // A file's name in UTF-8, as a server may send it: read a byte to a character, and written the same way.
    let raw = Data("HTTP/1.1 200 OK\r\nContent-Disposition: attachment; filename=\"caf".utf8) + Data([0xC3, 0xA9]) + Data(".txt\"\r\n\r\n".utf8)
    guard case .head(let head, _) = HTTPHead.parse(raw) else { return XCTFail("not a head") }
    XCTAssertEqual(head.serialized, raw)
  }
}

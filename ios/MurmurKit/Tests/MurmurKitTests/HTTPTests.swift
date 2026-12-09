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
}

final class AddressTests: XCTestCase {
  private func origins(_ typed: String) -> [String] { Address.candidates(typed).map(\.origin) }

  func testANameAloneIsTriedWhereMurmurUsuallyIs() {
    XCTAssertEqual(origins("umbrel.local"), ["http://umbrel.local:18793", "https://umbrel.local", "http://umbrel.local:3000", "http://umbrel.local"])
    XCTAssertEqual(origins(" Umbrel.local/ "), origins("umbrel.local"))
    XCTAssertEqual(origins("http://umbrel.local"), ["http://umbrel.local:18793", "http://umbrel.local", "http://umbrel.local:3000"])
  }

  func testAnAddressWithAPortOrASchemeIsTakenAtItsWord() {
    XCTAssertEqual(origins("192.168.1.20:3000"), ["http://192.168.1.20:3000", "https://192.168.1.20:3000"])
    XCTAssertEqual(origins("https://murmur.example.com"), ["https://murmur.example.com"])
    XCTAssertEqual(origins("murmur.example.com:443"), ["https://murmur.example.com"])
    XCTAssertEqual(origins("http://umbrel.local:18793/chat/abc?x=1#y"), ["http://umbrel.local:18793"])
    XCTAssertEqual(origins("[fd00::1]:3000").first, "http://[fd00::1]:3000")
  }

  func testWhatIsNotAnAddressIsNothing() {
    for typed in ["", "   ", "my umbrel", "ftp://umbrel.local", "http://", "umbrel.local:99999", "user@umbrel.local", "a<b>"] {
      XCTAssertEqual(origins(typed), [], typed)
    }
  }

  func testAnOriginRoundTrips() {
    XCTAssertEqual(Upstream(origin: "http://umbrel.local:18793")?.origin, "http://umbrel.local:18793")
    XCTAssertEqual(Upstream(origin: "HTTPS://Murmur.Example.com:443/")?.origin, "https://murmur.example.com")
    XCTAssertEqual(Upstream(origin: "http://[fd00::1]:3000")?.authority, "[fd00::1]:3000")
    XCTAssertNil(Upstream(origin: "http://umbrel.local/path"))
    XCTAssertNil(Upstream(origin: "umbrel.local"))
    XCTAssertEqual(Upstream(origin: "http://umbrel.local:18793")?.key, "http-umbrel.local-18793")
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
}

final class HopeTests: XCTestCase {
  func testAHomeAddressIsKnownFromOneOnTheInternet() {
    for host in ["umbrel.local", "umbrel-2.local", "192.168.1.20", "10.0.0.5", "172.16.4.1", "169.254.1.1", "nas", "[fe80::1]", "[fd00::1]"] {
      XCTAssertTrue(Hope.isLocal(host), host)
    }
    for host in ["murmur.example.com", "umbrel.tail1234.ts.net", "8.8.8.8", "172.32.0.1", "localhost", "127.0.0.1", "[::1]", "[2001:db8::1]", "192.168.1"] {
      XCTAssertFalse(Hope.isLocal(host), host)
    }
  }

  func testOnMobileDataAloneAHomesMurmurIsNotWaitedFor() {
    XCTAssertTrue(Hope.none(for: "umbrel.local", wifi: false, wired: false, other: false))
    XCTAssertFalse(Hope.none(for: "umbrel.local", wifi: true, wired: false, other: false))
    // A VPN (Tailscale) may well lead home.
    XCTAssertFalse(Hope.none(for: "umbrel.local", wifi: false, wired: false, other: true))
    XCTAssertFalse(Hope.none(for: "murmur.example.com", wifi: false, wired: false, other: false))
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

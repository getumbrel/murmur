import XCTest
@testable import MurmurKit

/// The rule for falling back on the public relays, step by step, as Away.swift keeps to it: a look every half minute,
/// asking Murmur's own relays whether they answer only while the public ones are in use. The same cases as the server's
/// (server/anywhere.test.ts), so the two can't drift apart.
final class FallbackTests: XCTestCase {
  private let ours = Gate.relays
  private let publicOne = "https://euc1-1.relay.n0.iroh.link./"
  private var rule = Fallback(now: Date(timeIntervalSince1970: 0))
  private var minutes: Double = 0
  /// Whether Murmur's own answer when they're asked, and whether the public ones do (false for both: no network).
  private var answering = false
  private var publicUp = true
  private var asked = 0
  private var checks = 0

  private func at(_ minutes: Double) -> Date { Date(timeIntervalSince1970: minutes * 60) }

  /// On to that many minutes after the endpoint was made, looking every half minute as the app does.
  private func until(_ end: Double) {
    while minutes + 0.5 <= end {
      minutes += 0.5
      if rule.using {
        asked += 1
        rule.answered(answering, at: at(minutes))
      } else if rule.due(at: at(minutes)) {
        checks += 1
        rule.checked(ours: answering, anyPublic: publicUp, at: at(minutes))
      }
      _ = rule.step(at: at(minutes))
    }
  }

  func testFallsBackAfterTwoMinutesWithNoneOfOursHomeAndGoesBackOnceOursHaveAnsweredForThree() {
    until(1.75)
    XCTAssertFalse(rule.using)
    XCTAssertEqual(asked + checks, 0)
    until(2.25)
    XCTAssertTrue(rule.using)
    XCTAssertEqual(checks, 1)
    // At home on a public one, which isn't Murmur's.
    rule.home([publicOne], at: at(2.25))
    until(12.25)
    XCTAssertTrue(rule.using)
    XCTAssertGreaterThan(asked, 0)
    answering = true
    until(15.25)
    XCTAssertTrue(rule.using)
    until(15.75)
    XCTAssertFalse(rule.using)
  }

  func testNeverFallsBackWhileOneOfOursIsHome() {
    rule.home([ours[2]], at: at(0))
    until(30)
    XCTAssertFalse(rule.using)
    XCTAssertEqual(asked, 0)
  }

  func testCountsAgainFromTheStartWhenOursDontAnswerEvenOnce() {
    until(2.25)
    answering = true
    until(4.75)
    XCTAssertTrue(rule.using)
    answering = false
    until(5.25)
    answering = true
    until(8.25)
    XCTAssertTrue(rule.using)
    until(8.75)
    XCTAssertFalse(rule.using)
  }

  func testWaitsTwiceAsLongAfterGoingBackDidntLastAndAsLongAsBeforeOnceItHas() {
    until(2.25)
    answering = true
    until(5.75)
    XCTAssertFalse(rule.using)
    // None of ours becomes home, and they stop answering: back on the public ones two minutes later.
    answering = false
    until(7.75)
    XCTAssertTrue(rule.using)
    answering = true
    until(13.75)
    XCTAssertTrue(rule.using)
    until(14.25)
    XCTAssertFalse(rule.using)
    // This time one does, and stays for ten minutes and more.
    rule.home([ours[0]], at: at(14.25))
    until(25)
    rule.home([], at: at(25))
    answering = false
    until(27.25)
    answering = true
    XCTAssertTrue(rule.using)
    until(30.25)
    XCTAssertTrue(rule.using)
    until(30.75)
    XCTAssertFalse(rule.using)
  }

  func testGoesBackWithoutWaitingForAHomeThatsOursAlready() {
    until(2.25)
    // The library may pick one of Murmur's own as home while the public ones are there too, if it's quicker.
    rule.home([ours[1]], at: at(2.25))
    answering = true
    until(5.75)
    XCTAssertFalse(rule.using)
    until(60)
    XCTAssertFalse(rule.using)
  }

  func testSaysEachStepOnce() {
    var steps: [Fallback.Step] = []
    var fresh = Fallback(now: at(0))
    for half in 1...20 {
      let now = at(Double(half) / 2)
      // Ours answer only while the public ones are in use.
      if fresh.using { fresh.answered(true, at: now) } else if fresh.due(at: now) { fresh.checked(ours: false, anyPublic: true, at: now) }
      if let step = fresh.step(at: now) { steps.append(step) }
    }
    XCTAssertEqual(steps, [.fallBack, .goBack, .fallBack])
  }

  func testNeverFallsBackForANetworkThatsDownAndNeverOnceItsBackWithOursFine() {
    publicUp = false
    until(10)
    XCTAssertFalse(rule.using)
    // It asked, every half minute from two minutes on, and nothing answered.
    XCTAssertEqual(checks, 17)
    answering = true
    publicUp = true
    // A look finds ours answering, and the library settles on one of them moments later.
    until(10.75)
    rule.home([ours[0]], at: at(10.75))
    until(30)
    XCTAssertFalse(rule.using)
  }

  func testFallsBackWhenOursAnswerButTurnItAwayForTwoMinutesAndWaitsLongerEachTime() {
    // The gate's list is down, say: the relays are up, but none will carry a Murmur it can't vouch for.
    answering = true
    let expected: [(Double, Bool)] = [(3.75, false), (4.25, true), (7.25, true), (7.75, false), (11.25, false), (11.75, true),
                                      (17.75, true), (18.25, false), (22.25, true), (34.25, true), (34.75, false)]
    for (when, using) in expected {
      until(when)
      XCTAssertEqual(rule.using, using, "at \(when) minutes")
    }
  }

  func testFallsBackAtTheFirstLookAPublicRelayAnswersOnceTheNetworkIsBackAndOursStillArent() {
    publicUp = false
    until(6.25)
    XCTAssertFalse(rule.using)
    publicUp = true
    until(6.5)
    XCTAssertTrue(rule.using)
  }

  func testWouldntFallBackWithoutAsking() {
    var fresh = Fallback(now: at(0))
    XCTAssertTrue(fresh.due(at: at(2)))
    XCTAssertNil(fresh.step(at: at(2)))
    fresh.checked(ours: false, anyPublic: true, at: at(2))
    XCTAssertEqual(fresh.step(at: at(2.5)), .fallBack)
  }

  func testKnowsOurRelaysHoweverTheyreWritten() {
    XCTAssertTrue(Fallback.isOurs("https://murmur-relay-sgp.umbrel.com./", ours))
    XCTAssertTrue(Fallback.isOurs("HTTPS://MURMUR-RELAY-FRA.UMBREL.COM", ours))
    XCTAssertFalse(Fallback.isOurs(publicOne, ours))
    XCTAssertFalse(Fallback.isOurs("not a relay", ours))
  }
}

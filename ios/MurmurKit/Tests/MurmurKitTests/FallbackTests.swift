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

  func testFallsBackWhenOursAnswerButTurnItAwayForTwoMinutesAndAvoidsBlackoutLoop() {
    // The gate's list is down, say: the relays answer `/ping` (200 OK), but none will carry a Murmur it can't vouch for.
    answering = true
    until(3.75)
    XCTAssertFalse(rule.using)
    until(4.25)
    XCTAssertTrue(rule.using)
    // Stays on public relays without flapping off into 4-minute blackout loops every 3/6/12 minutes on `/ping` alone.
    for when in [7.75, 18.25, 34.75, 64.0] {
      until(when)
      XCTAssertTrue(rule.using, "should stay on public relays at \(when) minutes")
    }
    // Eventually probes back after `upMost` (60 min after first `answered(true)` at 4.5 -> 64.5).
    until(64.75)
    XCTAssertFalse(rule.using)
  }

  func testRefusedFallbackGoesBackPromptlyOnceOneOfOursBecomesHome() {
    answering = true
    until(4.25)
    XCTAssertTrue(rule.using)
    // Once the gate accepts us and one of ours becomes home, recovers within `Fallback.up` (3 min).
    rule.home([ours[0]], at: at(4.25))
    until(7.25)
    XCTAssertTrue(rule.using)
    until(7.75)
    XCTAssertFalse(rule.using)
  }

  func testRequiresContinuousHomeAfterGoingBackToResetBackoff() {
    // First fallback -> goBack (backAt = 5.5, patience starts at 3m).
    until(2.25)
    answering = true
    until(5.75)
    XCTAssertFalse(rule.using)
    // Fails again quickly -> patience doubles to 6m; goes back at 14.0.
    answering = false
    until(7.75)
    XCTAssertTrue(rule.using)
    answering = true
    until(14.25)
    XCTAssertFalse(rule.using)
    // One of ours becomes home at 14.25, drops briefly at 22.0, returns at 22.5, then drops at 25.0.
    // Continuous home after 22.5 was only 2.5 min (< 10 min held), so patience MUST stay doubled (6m, not 3m)!
    rule.home([ours[0]], at: at(14.25))
    until(22.0)
    rule.home([], at: at(22.0))
    rule.home([ours[0]], at: at(22.5))
    until(25.0)
    rule.home([], at: at(25.0))
    answering = false
    until(27.25)
    XCTAssertTrue(rule.using)
    answering = true
    // Because backoff never reset (and doubled again on the 27.0 fallback from 6m to 12m),
    // it stays on public relays past 3m (30.75) and past 6m (33.75), only going back after 12m (39.5).
    until(33.75)
    XCTAssertTrue(rule.using)
    until(39.75)
    XCTAssertFalse(rule.using)
  }

  func testMonotonicClockIgnoresBackwardWallClockJumps() {
    var mono = Fallback(now: 100.0)
    XCTAssertFalse(mono.due(at: 219.0))
    XCTAssertTrue(mono.due(at: 220.0))
    // Backward jump cannot move internal state backwards or un-due it.
    mono.checked(ours: false, anyPublic: true, at: 220.0)
    XCTAssertEqual(mono.step(at: 50.0), .fallBack)
    XCTAssertTrue(mono.using)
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

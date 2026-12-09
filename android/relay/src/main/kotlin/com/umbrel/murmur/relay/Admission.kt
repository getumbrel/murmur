// Which connections the relay serves, once it knows where the app's web view
// connects from (Relay.admits). Plain logic, decided once a launch.

package com.umbrel.murmur.relay

/**
 * The first request of a launch with the app's cookie decides: it can only be the app's own web view's (the cookie is
 * new each launch, and the app's first page is what's given it), so where that connection came from is where the web
 * view connects from. From the app's own process: from then on only this process is served (strict). From anywhere
 * else (a web view that does its networking in a process of its own): the check can't tell the web view from anyone,
 * so it's off for the launch and the cookie alone decides, as it always did (off).
 *
 * @param decided Told once, the moment it's decided: true for strict.
 */
internal class Admission(private val decided: (strict: Boolean) -> Unit = {}) {
  enum class Mode { UNDECIDED, STRICT, OFF }

  @Volatile
  var mode: Mode = Mode.UNDECIDED
    private set

  /**
   * A request, before its cookie is looked at: whether it may go on. In strict mode a connection from elsewhere doesn't,
   * unless it's a sign-in coming back from the person's browser, which never carries the cookie and only reaches its
   * own two addresses (Exchange's `isReturn`).
   */
  fun stranger(ours: Boolean, isReturn: Boolean): Boolean = ours || isReturn || mode != Mode.STRICT

  /** A request carrying the app's cookie: whether it's served. The first one decides the mode. */
  fun cookie(ours: Boolean): Boolean {
    val first = synchronized(this) {
      if (mode != Mode.UNDECIDED) {
        false
      } else {
        mode = if (ours) Mode.STRICT else Mode.OFF
        true
      }
    }
    if (first) {
      try {
        decided(mode == Mode.STRICT)
      } catch (_: Exception) {
      }
    }
    return ours || mode == Mode.OFF
  }
}

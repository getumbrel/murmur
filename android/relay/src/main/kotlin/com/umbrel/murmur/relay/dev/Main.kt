// The Android app's relay, run on a computer, for working on it without a phone
// or an emulator: a browser stands in for the app's web view (docs/IOS.md has
// the same for the iPhone's, `swift run murmur-relay`).
//
//   ./gradlew run --args="--shell <built shell folder> [--port N] [--storage <folder>]"
//
// It listens on this computer alone and asks for no cookie, so only use it for
// development. It reaches a Murmur at a plain address instead of by its key:
// MURMUR_AT=localhost:3000 is where every code leads. --port is for when
// something else has the usual one (the iPhone app in a simulator does).
// The twin of ios/MurmurKit/Sources/murmur-relay/main.swift.

package com.umbrel.murmur.relay.dev

import com.umbrel.murmur.relay.DirectoryShell
import com.umbrel.murmur.relay.Carried
import com.umbrel.murmur.relay.Carrier
import com.umbrel.murmur.relay.DirectCarrier
import com.umbrel.murmur.relay.Relay
import com.umbrel.murmur.relay.Remote
import com.umbrel.murmur.relay.Server
import com.umbrel.murmur.relay.Upstream
import java.io.File
import java.util.concurrent.CountDownLatch
import kotlin.system.exitProcess

private const val USAGE = "usage: relay [--shell <folder>] [--port N] [--storage <folder>]"

/** Every Murmur, whatever its id, is the one running at this address. */
private class Everywhere(address: String) : Carrier {
  override val id: String = "d".repeat(64)
  private val direct = DirectCarrier(id)
  private val upstream = Upstream.parse("http://$address")

  override fun open(remote: Remote, timeoutMs: Long): Carried {
    direct.place(remote.id, upstream)
    return direct.open(remote, timeoutMs)
  }
}

public fun main(arguments: Array<String>) {
  var shell: File? = null
  var storage = File(System.getProperty("java.io.tmpdir"), "murmur-relay")
  var port = Relay.PORT
  val given = arguments.iterator()
  fun next(): String = if (given.hasNext()) given.next() else usage()
  while (given.hasNext()) {
    when (given.next()) {
      "--shell" -> shell = File(next())
      "--storage" -> storage = File(next())
      "--port" -> port = next().toIntOrNull()?.takeIf { it in 1..65535 } ?: usage()
      else -> usage()
    }
  }

  val relay = Relay(Relay.App("macos", "Mac", "dev"), shell?.let { DirectoryShell(it) }, storage, guarded = false, firstPort = port)
  val says = { server: Server? -> println(server?.let { "Opens ${it.name ?: "a Murmur"} (${it.id.take(8)}…)" } ?: "Opens no Murmur") }
  relay.onServerChange = says
  relay.carrier = Everywhere(System.getenv("MURMUR_AT") ?: "localhost:3000")
  try {
    relay.start()
  } catch (e: Exception) {
    System.err.println("Couldn’t listen: $e")
    exitProcess(1)
  }
  println("Murmur’s relay is at ${relay.origin}")
  relay.server?.let(says)
  Runtime.getRuntime().addShutdownHook(Thread { relay.close() })
  CountDownLatch(1).await()
}

private fun usage(): Nothing {
  System.err.println(USAGE)
  exitProcess(2)
}

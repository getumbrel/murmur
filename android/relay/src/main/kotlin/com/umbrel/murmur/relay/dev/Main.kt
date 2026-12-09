// The Android app's relay, run on a computer, for working on it without a phone
// or an emulator: a browser stands in for the app's web view (docs/IOS.md has
// the same for the iPhone's, `swift run murmur-relay`).
//
//   ./gradlew run --args="--shell <built shell folder> [--port N] [--find host:port,…] [--storage <folder>]"
//
// It listens on this computer alone and asks for no cookie, so only use it for
// development. --find (or MURMUR_FIND) has it find a Murmur you're running
// here. --port is for when something else has the usual one (the iPhone app in
// a simulator does).
// The twin of ios/MurmurKit/Sources/murmur-relay/main.swift.

package com.umbrel.murmur.relay.dev

import com.umbrel.murmur.relay.DirectoryShell
import com.umbrel.murmur.relay.Discovery
import com.umbrel.murmur.relay.Relay
import java.io.File
import java.util.concurrent.CountDownLatch
import kotlin.system.exitProcess

private const val USAGE = "usage: relay [--shell <folder>] [--port N] [--find host:port,…] [--storage <folder>]"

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
      "--find" -> Discovery.extra = Discovery.places(next())
      else -> usage()
    }
  }

  val relay = Relay(Relay.App("macos", "Mac", "dev"), shell?.let { DirectoryShell(it) }, storage, guarded = false, firstPort = port)
  relay.onServerChange = { server -> println(server?.let { "Opens ${it.upstream.origin}" } ?: "Opens no Murmur") }
  try {
    relay.start()
  } catch (e: Exception) {
    System.err.println("Couldn’t listen: $e")
    exitProcess(1)
  }
  println("Murmur’s relay is at ${relay.origin}")
  relay.server?.let { println("Opens ${it.upstream.origin}") }
  Runtime.getRuntime().addShutdownHook(Thread { relay.close() })
  CountDownLatch(1).await()
}

private fun usage(): Nothing {
  System.err.println(USAGE)
  exitProcess(2)
}

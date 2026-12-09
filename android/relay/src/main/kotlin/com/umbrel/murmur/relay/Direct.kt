// A carrier for working on the relay, and for its tests: each Murmur is a
// plain address on this computer, dialed as it is. The app never uses it; the
// real one connects two keys (app's Away.kt).
// The twin of ios/MurmurKit/Sources/MurmurKit/Direct.swift.

package com.umbrel.murmur.relay

import java.io.IOException
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap

/** @param id What this device calls itself. */
public class DirectCarrier(override val id: String = "d".repeat(64)) : Carrier {
  private val places = ConcurrentHashMap<String, Upstream>()

  /** Where the Murmur with this id answers. Null takes it away: it's out of reach from then on. */
  public fun place(id: String, at: Upstream?) {
    if (at == null) places.remove(id.lowercase()) else places[id.lowercase()] = at
  }

  override fun open(remote: Remote, timeoutMs: Long): Carried {
    val upstream = places[remote.id] ?: throw IOException("Out of reach")
    val socket = try {
      Dial.socket(upstream, timeoutMs)
    } catch (e: DialException) {
      throw IOException("Out of reach", e)
    }
    return Stream(socket)
  }

  private class Stream(private val socket: Socket) : Carried {
    private val buffer = ByteArray(READ_SIZE)

    override fun read(): ByteArray {
      val count = socket.getInputStream().read(buffer)
      return if (count <= 0) EMPTY else buffer.copyOf(count)
    }

    override fun write(bytes: ByteArray) {
      socket.getOutputStream().apply {
        write(bytes)
        flush()
      }
    }

    override fun finish() {
      quietly { socket.shutdownOutput() }
    }

    override fun cancel() {
      quietly { socket.close() }
    }
  }
}

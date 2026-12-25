// The network the device is on: whether it has a connection at all, Android
// 17's permission to reach the local network, and which connections to the
// relay come from the app itself.

package com.umbrel.murmur

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.core.content.getSystemService
import com.sun.jna.Library
import com.sun.jna.Native
import com.sun.jna.ptr.IntByReference
import com.umbrel.murmur.relay.Relay
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.ByteOrder
import android.net.Network as Link

/** Android can replace the default without ever reporting the device offline. Only the callback changes it. */
internal class DefaultNetwork<T : Any>(initial: Result<T?>) {
  private var current = initial.getOrNull()
  @Volatile
  var online = initial.map { it != null }.getOrNull()
    private set

  fun available(network: T): Boolean {
    if (network == current) return false
    current = network
    online = true
    return true
  }

  fun lost(network: T): Boolean {
    if (network != current) return false
    current = null
    online = false
    return true
  }
}

object Network {
  /**
   * Tells the relay whether the device has any connection at all: with none, a Murmur isn't waited for. `changed` hears of
   * each change, and whether it's the device coming back from having none.
   */
  fun watch(context: Context, relay: Relay, changed: (back: Boolean) -> Unit) {
    val connectivity = context.getSystemService<ConnectivityManager>() ?: return
    val path = DefaultNetwork(runCatching { connectivity.activeNetwork })
    relay.online = { path.online }
    connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Link) {
        val back = path.online == false
        if (!path.available(network)) return
        relay.networkBack()
        changed(back)
        if (back) Working.connected()
      }

      override fun onLost(network: Link) {
        if (path.lost(network)) changed(false)
      }
    })
  }
}

/**
 * Android 17's permission to reach the local network (`ACCESS_LOCAL_NETWORK`, which Settings shows among "Nearby
 * devices"). Before it, every app could. A Murmur is reached by its key, which doesn't need it; with it, the way to a
 * Murmur at home can go straight across the home network instead of the long way round. So it's asked once, after the
 * first Murmur is open (MainActivity), and a no changes nothing.
 */
object Leave {
  fun granted(context: Context): Boolean =
    Build.VERSION.SDK_INT < 37 || ContextCompat.checkSelfPermission(context, PERMISSION) == PackageManager.PERMISSION_GRANTED

  @SuppressLint("InlinedApi")
  const val PERMISSION = Manifest.permission.ACCESS_LOCAL_NETWORK
}

/**
 * Whether a connection to the relay comes from a socket in this app's own process, which is where Android's web view
 * does its networking (relay's `Relay.admits`). The accepted socket's other end is the client's own address: the
 * process's open descriptors are queried directly with libc `getsockname`/`getpeername` (via JNA, never `dup` or
 * `close`, so no descriptor lifetime or POSIX `fcntl` lock on WebView's SQLite/LevelDB files is ever disturbed).
 * Both ends are matched exactly: a connection is its two ends and no two share them. Never throws.
 */
object OwnSockets {
  interface LibC : Library {
    fun getsockname(fd: Int, addr: ByteArray, len: IntByReference): Int
    fun getpeername(fd: Int, addr: ByteArray, len: IntByReference): Int
  }

  internal const val AF_INET = 2
  internal const val AF_INET6 = 10

  private val libc: LibC? by lazy {
    try {
      Native.load("c", LibC::class.java)
    } catch (_: Throwable) {
      null
    }
  }

  /**
   * Descriptors that were the web view's connection to the relay lately. Each request is a connection of its own, and a
   * new descriptor takes the lowest number free, so the next one is most often at one of these: they're looked at first,
   * and the rest only when none of them is it.
   */
  private val lately = IntArray(8) { -1 }
  private var next = 0

  fun connects(socket: Socket): Boolean = try {
    val theirs = socket.remoteSocketAddress as? InetSocketAddress
    val relays = socket.localSocketAddress as? InetSocketAddress
    theirs != null && relays != null && theirs.address.isLoopbackAddress && !same(theirs, relays) && find(theirs, relays)
  } catch (_: Throwable) {
    false
  }

  private fun find(theirs: InetSocketAddress, relays: InetSocketAddress): Boolean {
    val c = libc ?: return false
    val buf = ByteArray(128)
    val len = IntByReference()
    val first = synchronized(lately) { lately.copyOf() }
    for (number in first) if (number >= 0 && isIt(c, number, theirs, relays, buf, len)) return true
    val names = File("/proc/self/fd").list() ?: return false
    for (name in names) {
      val number = name.toIntOrNull() ?: continue
      if (number in first) continue
      if (!isIt(c, number, theirs, relays, buf, len)) continue
      synchronized(lately) {
        lately[next] = number
        next = (next + 1) % lately.size
      }
      return true
    }
    return false
  }

  /** Whether that descriptor is the other end of the connection: at their address and port, connected to the relay's. */
  private fun isIt(
    c: LibC,
    number: Int,
    theirs: InetSocketAddress,
    relays: InetSocketAddress,
    buf: ByteArray,
    len: IntByReference,
  ): Boolean {
    len.value = buf.size
    if (c.getsockname(number, buf, len) != 0) return false
    val own = parseSockaddr(buf, len.value) ?: return false
    if (!same(own, theirs)) return false
    len.value = buf.size
    if (c.getpeername(number, buf, len) != 0) return false
    val peer = parseSockaddr(buf, len.value) ?: return false
    return same(peer, relays)
  }

  /** Parses a Linux/Android `sockaddr_in` (`AF_INET`) or `sockaddr_in6` (`AF_INET6`) buffer into an `InetSocketAddress`. */
  internal fun parseSockaddr(
    bytes: ByteArray,
    length: Int,
    bigEndianFamily: Boolean = ByteOrder.nativeOrder() == ByteOrder.BIG_ENDIAN,
  ): InetSocketAddress? {
    if (length < 2 || length > bytes.size) return null
    val family = if (bigEndianFamily) {
      ((bytes[0].toInt() and 0xff) shl 8) or (bytes[1].toInt() and 0xff)
    } else {
      (bytes[0].toInt() and 0xff) or ((bytes[1].toInt() and 0xff) shl 8)
    }
    return when (family) {
      AF_INET -> {
        if (length < 8) return null
        val port = ((bytes[2].toInt() and 0xff) shl 8) or (bytes[3].toInt() and 0xff)
        val address = InetAddress.getByAddress(bytes.copyOfRange(4, 8))
        InetSocketAddress(address, port)
      }
      AF_INET6 -> {
        if (length < 24) return null
        val port = ((bytes[2].toInt() and 0xff) shl 8) or (bytes[3].toInt() and 0xff)
        val address = InetAddress.getByAddress(bytes.copyOfRange(8, 24))
        InetSocketAddress(address, port)
      }
      else -> null
    }
  }

  /** The same address and port, however an IPv4 address is written (as itself, or inside an IPv6 one). */
  internal fun same(a: InetSocketAddress, b: InetSocketAddress): Boolean = a.port == b.port && plain(a.address) == plain(b.address)

  private fun plain(address: InetAddress): InetAddress = try {
    InetAddress.getByAddress(address.address)
  } catch (_: Exception) {
    address
  }
}

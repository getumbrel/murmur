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
import android.os.ParcelFileDescriptor
import android.system.Os
import androidx.core.content.ContextCompat
import androidx.core.content.getSystemService
import com.umbrel.murmur.relay.Relay
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.atomic.AtomicReference
import android.net.Network as Link

object Network {
  /** Tells the relay whether the device has any connection at all: with none, a Murmur isn't waited for. */
  fun watch(context: Context, relay: Relay) {
    val connectivity = context.getSystemService<ConnectivityManager>() ?: return
    val online = AtomicReference<Boolean?>()
    relay.online = { online.get() }
    connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Link) {
        online.set(true)
      }

      override fun onLost(network: Link) {
        online.set(false)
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
 * process's open files are looked through for the socket that is that end, with that very address and port, connected
 * to the very address and port the relay took it at. Both, exactly: a connection is its two ends and no two share
 * them, where a port alone can be had by anyone on another of this device's own addresses (127.0.0.2). Each is looked
 * at through a copy of its descriptor, so nothing of the web view's is touched. Never throws.
 */
object OwnSockets {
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
    theirs != null && relays != null && theirs.address.isLoopbackAddress && find(theirs, relays)
  } catch (_: Throwable) {
    false
  }

  private fun find(theirs: InetSocketAddress, relays: InetSocketAddress): Boolean {
    val first = synchronized(lately) { lately.copyOf() }
    for (number in first) if (number >= 0 && isIt(number, theirs, relays)) return true
    val names = File("/proc/self/fd").list() ?: return false
    for (name in names) {
      val number = name.toIntOrNull() ?: continue
      if (number in first) continue
      val target = try {
        Os.readlink("/proc/self/fd/$number")
      } catch (_: Exception) {
        continue
      }
      if (!target.startsWith("socket:") || !isIt(number, theirs, relays)) continue
      synchronized(lately) {
        lately[next] = number
        next = (next + 1) % lately.size
      }
      return true
    }
    return false
  }

  /** Whether that descriptor is the other end of the connection: at their address and port, connected to the relay's. */
  private fun isIt(number: Int, theirs: InetSocketAddress, relays: InetSocketAddress): Boolean {
    val copy = try {
      ParcelFileDescriptor.fromFd(number)
    } catch (_: Exception) {
      return false
    }
    return try {
      val own = Os.getsockname(copy.fileDescriptor) as? InetSocketAddress
      if (own == null || !same(own, theirs)) return false
      val peer = Os.getpeername(copy.fileDescriptor) as? InetSocketAddress
      peer != null && same(peer, relays)
    } catch (_: Exception) {
      false
    } finally {
      quietly { copy.close() }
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

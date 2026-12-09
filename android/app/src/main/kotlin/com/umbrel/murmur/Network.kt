// The network the device is on: what it's connected by, the Umbrels on it
// saying they're here, and Android 17's permission to reach any of it.

package com.umbrel.murmur

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.ext.SdkExtensions
import android.system.Os
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.core.content.getSystemService
import com.umbrel.murmur.relay.Browsed
import com.umbrel.murmur.relay.Browser
import com.umbrel.murmur.relay.Discovery
import com.umbrel.murmur.relay.LocalNetwork
import com.umbrel.murmur.relay.Relay
import java.io.File
import java.lang.ref.WeakReference
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import android.net.Network as Link
import com.umbrel.murmur.relay.Network as Connected

object Network {
  /** Tells the relay what the device is connected by, and when that changes; and how to look for Umbrels and ask leave. */
  fun watch(context: Context, relay: Relay) {
    val connectivity = context.getSystemService<ConnectivityManager>() ?: return
    val now = AtomicReference<Connected?>()
    relay.network = { now.get() }
    connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Link) {
        relay.networkChanged()
      }

      override fun onCapabilitiesChanged(network: Link, capabilities: NetworkCapabilities) {
        val wifi = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
        val wired = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
        val cellular = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
        // Anything else may lead home too: a VPN (Tailscale), a phone tethered over USB or Bluetooth. Mobile data alone can't.
        val other = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN) || !wifi && !wired && !cellular
        now.set(Connected(wifi, wired, other))
      }

      override fun onLost(network: Link) {
        now.set(Connected(wifi = false, wired = false, other = false))
        relay.networkChanged()
      }
    })
    Discovery.browser = Umbrels(context)
    LocalNetwork.allowed = { ask -> Leave.allowed(context, ask) }
  }
}

/**
 * Android 17's permission to reach the local network (`ACCESS_LOCAL_NETWORK`, which Settings shows among "Nearby
 * devices"). Before it, every app could. The relay asks before each dial to a home address (relay's `LocalNetwork`), and
 * only when the person has just asked to look does the system's question go to them, from the window on screen.
 */
object Leave {
  /** The window that can put the question, while it's on screen. */
  @Volatile
  var asker: WeakReference<MainActivity>? = null

  private val main = Handler(Looper.getMainLooper())
  /** One question at a time: a second asking waits for the first answer. */
  private val asking = Any()

  fun granted(context: Context): Boolean =
    Build.VERSION.SDK_INT < 37 || ContextCompat.checkSelfPermission(context, PERMISSION) == PackageManager.PERMISSION_GRANTED

  /**
   * Called on a relay thread, which waits for the person's answer: five minutes at most, since the question may wait
   * behind the notifications one (one question at a time, MainActivity) before it's even put. A window that goes away
   * answers no at once.
   */
  fun allowed(context: Context, ask: Boolean): Boolean {
    if (granted(context) || !ask) return granted(context)
    synchronized(asking) {
      if (granted(context)) return true
      val window = asker?.get() ?: return false
      val answered = CountDownLatch(1)
      main.post { window.askLeave { answered.countDown() } }
      answered.await(5, TimeUnit.MINUTES)
      return granted(context)
    }
  }

  @SuppressLint("InlinedApi")
  const val PERMISSION = Manifest.permission.ACCESS_LOCAL_NETWORK
}

/**
 * Umbrels saying they're here: umbrelOS advertises `_umbrel._tcp` over mDNS. Each is handed on by the name to reach it
 * by and the address it resolved to (relay's `Names.learn`), so a device whose system can't look `.local` names up still
 * gets there.
 */
private class Umbrels(context: Context) : Browser {
  private val nsd = context.getSystemService<NsdManager>()
  /** Below Android 14 the system resolves one service at a time. */
  private val resolving = Executors.newSingleThreadExecutor()

  override fun umbrels(seconds: Double): Browsed {
    val nsd = nsd ?: return Browsed(emptyList(), false)
    val deadline = System.nanoTime() + (seconds * 1e9).toLong()
    val hosts = Collections.synchronizedList(ArrayList<Browsed.Host>())
    /** What's still to be heard of, each with a way to stop listening for it. */
    val unheard = Collections.synchronizedList(ArrayList<() -> Unit>())
    val listener = object : NsdManager.DiscoveryListener {
      override fun onServiceFound(service: NsdServiceInfo) {
        resolve(nsd, service, deadline, unheard) { name, address -> hosts.add(Browsed.Host(name, address)) }
      }

      override fun onDiscoveryStarted(serviceType: String) {}
      override fun onDiscoveryStopped(serviceType: String) {}
      override fun onServiceLost(service: NsdServiceInfo) {}
      override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
        Log.w(TAG, "Couldn’t look for Umbrels ($errorCode)")
      }

      override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
    }
    try {
      nsd.discoverServices(TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
    } catch (_: SecurityException) {
      return Browsed(emptyList(), true)
    }
    Thread.sleep(((deadline - System.nanoTime()) / 1_000_000).coerceAtLeast(0))
    quietly { nsd.stopServiceDiscovery(listener) }
    // A service that never said where it is isn't listened for any longer: each look would leave one more behind.
    synchronized(unheard) { unheard.toList().also { unheard.clear() } }.forEach { it() }
    return Browsed(synchronized(hosts) { hosts.distinctBy { it.name } }, false)
  }

  /** Where a service is, within the time there is: the name to reach it by, and its address. */
  private fun resolve(nsd: NsdManager, service: NsdServiceInfo, deadline: Long, unheard: MutableList<() -> Unit>, found: (String, InetAddress?) -> Unit) {
    val left = { ((deadline - System.nanoTime()) / 1_000_000).coerceAtLeast(0) }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      // (Found after the look is over: nobody's waiting for it.)
      if (left() <= 0) return
      val callback = object : NsdManager.ServiceInfoCallback {
        val done = AtomicBoolean()
        val stop: () -> Unit = { if (done.compareAndSet(false, true)) quietly { nsd.unregisterServiceInfoCallback(this) } }

        override fun onServiceUpdated(info: NsdServiceInfo) {
          if (!done.compareAndSet(false, true)) return
          unheard.remove(stop)
          quietly { nsd.unregisterServiceInfoCallback(this) }
          val address = info.hostAddresses.sortedBy { it !is Inet4Address }.firstOrNull()
          resolving.execute { found(name(info, address), address) }
        }

        override fun onServiceInfoCallbackRegistrationFailed(errorCode: Int) {}
        override fun onServiceLost() {}
        override fun onServiceInfoCallbackUnregistered() {}
      }
      unheard.add(callback.stop)
      nsd.registerServiceInfoCallback(service, resolving, callback)
      return
    }
    resolving.execute {
      if (left() <= 0) return@execute
      val done = CountDownLatch(1)
      @Suppress("DEPRECATION")
      nsd.resolveService(service, object : NsdManager.ResolveListener {
        override fun onServiceResolved(info: NsdServiceInfo) {
          @Suppress("DEPRECATION")
          val address = info.host
          found(name(info, address), address)
          done.countDown()
        }

        override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) {
          done.countDown()
        }
      })
      done.await(left(), TimeUnit.MILLISECONDS)
    }
  }

  /**
   * The name to reach a service by: the host name the system reports, where it reports one. Otherwise its service name
   * as a `.local` name, if that leads to the same address; otherwise the address itself.
   */
  private fun name(info: NsdServiceInfo, address: InetAddress?): String {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && SdkExtensions.getExtensionVersion(Build.VERSION_CODES.TIRAMISU) >= 17) {
      val reported = info.hostname?.trim('.')?.lowercase()
      if (!reported.isNullOrEmpty()) return if (reported.contains('.')) reported else "$reported.local"
    }
    if (address == null) return "${info.serviceName.lowercase()}.local"
    val named = "${info.serviceName.lowercase()}.local"
    val same = runCatching { InetAddress.getAllByName(named).any { it == address } }.getOrDefault(false)
    if (same) return named
    return if (address is Inet4Address) address.hostAddress.orEmpty() else "[${address.hostAddress?.substringBefore('%')}]"
  }

  private companion object {
    const val TYPE = "_umbrel._tcp"
  }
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

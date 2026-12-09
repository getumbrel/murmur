// Trusting an Umbrel's own certificate.
//
// umbrelOS serves itself and its apps over HTTPS as well as plain http, with a
// certificate from an authority of its own that each Umbrel makes for itself
// (umbreld's lan-ingress). No phone trusts that authority by default. So when
// the app connects to a Murmur on an Umbrel, it asks the Umbrel for its
// authority once, remembers it for that Umbrel alone, and from then on reaches
// Murmur over HTTPS, accepting only certificates that authority issued: the
// person's sign-in and chats never cross the Wi-Fi in the clear. It's never
// installed for the rest of the device, and never trusted for anything else.
// The umbrelOS phone app does the same.
//
// The first asking is on trust: it happens over plain http, at the moment the
// person chooses that Umbrel on their own network. After that, an Umbrel whose
// certificate doesn't come from the remembered authority is not their Umbrel,
// and gets no answer.
// The twin of ios/MurmurKit/Sources/MurmurKit/Trust.swift.

package com.umbrel.murmur.relay

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.security.cert.CertPathBuilder
import java.security.cert.CertStore
import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.CollectionCertStoreParameters
import java.security.cert.PKIXBuilderParameters
import java.security.cert.TrustAnchor
import java.security.cert.X509CertSelector
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.Date
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

public object Trust {
  private const val SERVER_AUTH = "1.3.6.1.5.5.7.3.1"
  private const val ANY_USE = "2.5.29.37.0"

  /**
   * Whether a server's certificates (its own first) were issued by that authority and are good for a server right now.
   * The address isn't part of it: an Umbrel is reached by many (a name, an address, over Tailscale), and it's the
   * authority that says whose it is.
   * @param anchor The authority's certificate, DER.
   */
  public fun holds(chain: List<X509Certificate>, anchor: ByteArray): Boolean {
    if (chain.isEmpty()) return false
    val authority = x509(anchor) ?: return false
    return try {
      val leaf = chain.first()
      // A path from the server's own certificate to the authority, through whatever else it sent along, each one in its
      // dates and signed by the next (the platform's own checks, with no asking whether one was taken back).
      if (leaf != authority) {
        val parameters = PKIXBuilderParameters(setOf(TrustAnchor(authority, null)), X509CertSelector().apply { certificate = leaf }).apply {
          isRevocationEnabled = false
          date = Date()
          addCertStore(CertStore.getInstance("Collection", CollectionCertStoreParameters(chain)))
        }
        CertPathBuilder.getInstance("PKIX").build(parameters)
      }
      // Good for a server, right now: a certificate that says what it's for must say this.
      leaf.checkValidity()
      val uses = leaf.extendedKeyUsage
      uses == null || SERVER_AUTH in uses || ANY_USE in uses
    } catch (_: Exception) {
      false
    }
  }

  /** The certificate inside a PEM block (DER), or null when it isn't one. */
  internal fun certificate(pem: String): ByteArray? {
    val begin = pem.indexOf("-----BEGIN CERTIFICATE-----")
    val end = pem.indexOf("-----END CERTIFICATE-----")
    if (begin < 0 || end < 0 || begin + "-----BEGIN CERTIFICATE-----".length > end) return null
    val data = runCatching { Base64.getMimeDecoder().decode(pem.substring(begin + "-----BEGIN CERTIFICATE-----".length, end)) }.getOrNull()
      ?: return null
    return if (x509(data) != null) data else null
  }

  /** Where an Umbrel says what its authority is (umbrelOS's `system.localHttpsIdentity`, public, on its own page's port). */
  @Volatile
  internal var port: Int = 80

  /** The authority an Umbrel issues its certificates from, as it says so itself. Null for anything that isn't an Umbrel with HTTPS. */
  internal fun authority(of: String, timeoutMs: Long = 3_000): ByteArray? {
    val umbrel = Upstream(false, of, port)
    val answer = try {
      Ask.get(umbrel, "/trpc/system.localHttpsIdentity", timeoutMs = timeoutMs)
    } catch (_: DialException) {
      return null
    }
    if (answer.status != 200) return null
    val data = ((answer.json?.get("result") as? JsonObject)?.get("data") as? JsonObject)?.get("caCertificate") as? JsonPrimitive
    if (data == null || !data.isString) return null
    return certificate(data.content)
  }

  /** TLS that takes a server's certificates only from that one authority, at whatever name it was reached by. */
  internal fun context(anchor: ByteArray): SSLContext {
    val authority = x509(anchor)
    val manager = object : X509TrustManager {
      override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?): Unit =
        throw CertificateException("Not for clients")

      override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        if (chain == null || !holds(chain.toList(), anchor)) throw CertificateException("Not from this Umbrel's authority")
      }

      override fun getAcceptedIssuers(): Array<X509Certificate> = listOfNotNull(authority).toTypedArray()
    }
    return SSLContext.getInstance("TLS").apply { init(null, arrayOf(manager), null) }
  }

  private fun factory(): CertificateFactory = CertificateFactory.getInstance("X.509")

  private fun x509(der: ByteArray): X509Certificate? =
    runCatching { factory().generateCertificate(der.inputStream()) as X509Certificate }.getOrNull()
}

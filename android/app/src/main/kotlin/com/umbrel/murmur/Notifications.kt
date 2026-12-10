// Notifications with the app closed (docs/ANDROID.md, "Notifications"; the relay's Push.kt). The twin of
// ios/Murmur/Notifications.swift and its notification extension.
//
// The app signs up for Murmur's notifications the way a browser does, with keys of its own for each Murmur and a push
// address at a forwarder (push/) that hands Murmur's ciphertext to Google. The page does the signing up, through the
// bridge's `notifications`, exactly as it does with a browser's subscription. Google hands each note, still encrypted,
// to `Messages` below, which opens it with this device's keys and shows it in Murmur's own words; a tap opens the chat
// it's about, in the Murmur that sent it.
//
// A build without the forwarder's address and Firebase's four values has none of this: Firebase is never started, the
// page sees no `notifications` on the bridge, and nothing is asked that wasn't before.

package com.umbrel.murmur

import android.Manifest
import android.annotation.SuppressLint
import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.core.content.getSystemService
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.android.gms.tasks.Tasks
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.umbrel.murmur.relay.Push
import com.umbrel.murmur.relay.Seal
import com.umbrel.murmur.relay.Subscriptions
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.MessageDigest
import java.security.ProviderException
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

object Notifier {
  /** The forwarder this build signs up at, from the build value MURMUR_PUSH_URL (empty in the repository): https only. */
  val forwarder: String? = run {
    val address = BuildConfig.MURMUR_PUSH_URL.trimEnd('/')
    val uri = runCatching { URI(address) }.getOrNull()
    address.takeIf { uri != null && uri.scheme == "https" && !uri.host.isNullOrEmpty() && uri.rawQuery == null }
  }

  /** The Firebase app this build is, from its four build values: null unless all four are given. */
  private val options: FirebaseOptions? = run {
    val values = listOf(BuildConfig.MURMUR_FCM_PROJECT_ID, BuildConfig.MURMUR_FCM_APP_ID, BuildConfig.MURMUR_FCM_API_KEY, BuildConfig.MURMUR_FCM_SENDER_ID)
    if (values.any { it.isEmpty() }) null
    else FirebaseOptions.Builder().setProjectId(values[0]).setApplicationId(values[1]).setApiKey(values[2]).setGcmSenderId(values[3]).build()
  }

  /** There's a forwarder, Firebase's values, and Google Play services to deliver through: the bridge has `notifications`. */
  @Volatile
  var available = false
    private set

  /** The app is on the screen: a note still slides down, but without a sound (MainActivity's onStart and onStop). */
  @Volatile
  var inFront = false

  /** Called on the main thread when Firebase renews this device's push token, so an open page re-subscribes. */
  @Volatile
  var onTokenRefreshed: (() -> Unit)? = null

  private lateinit var app: Application
  private val main = Handler(Looper.getMainLooper())
  /** The keys, the Keystore and Google's token are worked with here, one thing at a time, never on the main thread. */
  private val work = Executors.newSingleThreadExecutor { Thread(it, "Murmur notifications") }

  /** This device's keys, one set for each Murmur, in a file sealed with a key of the Keystore's (KeystoreSeal). */
  internal val subscriptions: Subscriptions by lazy { Subscriptions(File(app.noBackupFilesDir, "Push/subscriptions"), KeystoreSeal("murmur.notifications")) }

  /** Firebase has started, or never will in this process. */
  private val started = CountDownLatch(1)

  private val nonceLock = Any()
  @Volatile
  private var cachedNonce: String? = null

  /** App-private nonce guarding `OPEN` intents against forged third-party launches of MainActivity. */
  internal fun openToken(context: Context): String {
    cachedNonce?.let { return it }
    return synchronized(nonceLock) {
      cachedNonce?.let { return@synchronized it }
      val prefs = context.applicationContext.getSharedPreferences("murmur_push", Context.MODE_PRIVATE)
      val existing = prefs.getString("open_nonce", null)?.takeIf { it.length >= 32 }
      val token = existing ?: ByteArray(32).also { SecureRandom().nextBytes(it) }
        .let { Base64.getUrlEncoder().withoutPadding().encodeToString(it) }
        .also { prefs.edit { putString("open_nonce", it) } }
      cachedNonce = token
      token
    }
  }

  /** Whether an `OPEN` intent carries this app's own nonce. */
  fun isOwnOpen(context: Context, intent: Intent): Boolean {
    val given = intent.getStringExtra(NONCE) ?: return false
    val expected = openToken(context)
    return MessageDigest.isEqual(given.toByteArray(Charsets.UTF_8), expected.toByteArray(Charsets.UTF_8))
  }

  internal fun tokenRefreshed() {
    main.post { onTokenRefreshed?.invoke() }
  }

  /**
   * At launch, before anything else: Firebase is started by hand, and only in a build that has all it needs. Off the main
   * thread, where it takes a while on a busy phone, so the window comes up as fast as it would without it; what needs
   * Firebase waits for it (`whenStarted`), and the work here is done in order after it.
   */
  fun start(app: Application) {
    this.app = app
    val options = options
    if (options == null || forwarder == null) {
      if (options != null) Log.w(TAG, "Notifications: Firebase's values but no forwarder address, so none")
      return started.countDown()
    }
    // (Google Play services hand the notes over: a phone without them can't be sent any.)
    if (GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(app) != ConnectionResult.SUCCESS) {
      Log.i(TAG, "Notifications: no Google Play services here, so none")
      return started.countDown()
    }
    available = true
    val began = SystemClock.uptimeMillis()
    work.execute {
      try {
        if (FirebaseApp.getApps(app).isEmpty()) FirebaseApp.initializeApp(app, options)
        Log.d(TAG, "Notifications: Firebase started in ${SystemClock.uptimeMillis() - began} ms")
      } catch (e: Exception) {
        available = false
        Log.e(TAG, "Notifications: Firebase didn't start (${e.javaClass.simpleName})")
      } finally {
        started.countDown()
      }
    }
  }

  /** Waits, a few seconds at most, for Firebase to have started (Messages, which Google may start the process for). */
  fun whenStarted() {
    started.await(10, TimeUnit.SECONDS)
  }

  // ── What the device says ──────────────────────────────────────────────────

  /**
   * What the device says about Murmur's notifications, in the page's words: allowed, not asked yet (Android 13 and later,
   * before the app's one question), or refused (the question said no, or they're off in Settings, or Agents is).
   */
  fun permission(context: Context, asked: Boolean): String {
    if (NotificationManagerCompat.from(context).areNotificationsEnabled()) {
      val agents = context.getSystemService<NotificationManager>()?.getNotificationChannel(AGENTS)
      return if (agents?.importance == NotificationManager.IMPORTANCE_NONE) "denied" else "granted"
    }
    val unasked = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !asked &&
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    return if (unasked) "default" else "denied"
  }

  // ── The page's side (the bridge's `notifications`) ───────────────────────

  /**
   * One of the three calls, from Murmur's own page (`murmur`, by its id); `done` has the answer the page's promise resolves
   * to, on the main thread.
   */
  fun answer(window: MainActivity, call: String, key: String?, murmur: String, done: (Any?) -> Unit) {
    if (!available) return done(null)
    when (call) {
      "permission" -> done(permission(window, window.model.askedNotifications))
      "request" -> window.requestNotifications { done(permission(window, window.model.askedNotifications)) }
      "subscribe" -> subscribe(key, murmur, done)
      else -> done(null)
    }
  }

  /**
   * This device's subscription for a Murmur whose push key is `key` (a P-256 point, base64url, as GET
   * /murmur/notifications says), the shape a browser's is: the forwarder's address, naming Google's token for this device
   * and which keys, and the keys. Null when notifications aren't allowed, or Google gave no token.
   */
  private fun subscribe(key: String?, murmur: String, done: (Any?) -> Unit) {
    val point = key?.let { Push.unb64(it) }
    if (key == null || point == null || point.size != 65 || point[0].toInt() != 4 || permission(app, true) != "granted") return done(null)
    work.execute {
      val answer = try {
        val token = token()
        if (token == null) null
        else {
          val (id, subscription) = subscriptions.subscription(murmur, key)
          JSONObject()
            .put("endpoint", "$forwarder/fcm/$token/$id")
            .put("keys", JSONObject().put("p256dh", subscription.p256dh).put("auth", subscription.auth))
        }
      } catch (e: Exception) {
        Log.e(TAG, "Notifications: couldn't make this device's keys (${e.javaClass.simpleName})")
        null
      }
      main.post { done(answer) }
    }
  }

  /**
   * Google's token for this device, got the first time and kept by Firebase from then on (a new one leads to a new
   * address the next time the page asks, which replaces the old with Murmur). Null when Google couldn't be reached.
   */
  private fun token(): String? = try {
    val messaging = FirebaseMessaging.getInstance()
    val token = Tasks.await(messaging.token, 20, TimeUnit.SECONDS)
    // Registered now, with the person's leave: Firebase keeps the token fresh from here on, by itself.
    if (!messaging.isAutoInitEnabled) messaging.isAutoInitEnabled = true
    token
  } catch (e: Exception) {
    Log.w(TAG, "Notifications: Google gave no token (${(e.cause ?: e).javaClass.simpleName}: ${(e.cause ?: e).message?.take(120)})")
    null
  }

  /** A Murmur forgotten, or that removed this device: what it sends from now on can't be opened here. */
  fun forget(murmur: String) {
    if (!::app.isInitialized) return
    work.execute {
      try {
        subscriptions.forget(murmur)
      } catch (_: Exception) {
      }
    }
  }

  // ── Showing a note ────────────────────────────────────────────────────────

  /**
   * A note, as Google handed it over (`m`, the note as Murmur's server sent it; `k`, which keys). Opened and shown in
   * Murmur's own words, one per chat, a newer in place of an older; a tap opens that chat in the Murmur that sent it. One
   * that can't be opened shows the general line, as on iPhone. One for keys this device no longer has (a Murmur it
   * forgot) isn't shown at all: nothing here could open it, or say whose it is.
   */
  @SuppressLint("MissingPermission")
  fun show(context: Context, data: Map<String, String>) {
    val keys = data["k"]?.let { subscriptions.subscription(it) }
    if (keys == null) {
      Log.i(TAG, "Notifications: one for keys this device no longer has, let go")
      return
    }
    val opened = Push.note(data, keys)
    if (opened == null) Log.w(TAG, "Notifications: one couldn't be opened, so it says only that there's something new")
    val note = opened?.note
    val murmur = keys.murmur
    channels(context)
    // Murmur's server holds back the one about what the person is looking at, so with the app in front this is another
    // chat's: it slides down to be tapped across to, without a sound.
    val quiet = inFront
    val tag = murmur + "\n" + (note?.tag ?: "general")
    val open = Intent(context, MainActivity::class.java)
      .setAction(OPEN)
      .setData(Uri.fromParts("murmur-note", tag, null))
      .putExtra(MURMUR, murmur)
      .putExtra(PLACE, note?.let { Push.place(it) } ?: "/")
      .putExtra(NONCE, openToken(context))
    val tap = PendingIntent.getActivity(context, tag.hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val title = note?.title ?: context.getString(R.string.app_name)
    val body = note?.body ?: context.getString(R.string.something_new)
    val notification = NotificationCompat.Builder(context, if (quiet) QUIET else AGENTS)
      .setSmallIcon(R.drawable.ic_note)
      .setColor(context.getColor(R.color.accent))
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setWhen(note?.at ?: System.currentTimeMillis())
      .setShowWhen(true)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setContentIntent(tap)
      .setAutoCancel(true)
      .build()
    try {
      NotificationManagerCompat.from(context).notify(tag, NOTE, notification)
    } catch (_: SecurityException) {
      // Not allowed any longer: Murmur hears so the next time the page looks.
    }
  }

  /**
   * The two kinds Android's settings list: Agents, which sounds and slides down as the phone's settings say, and the same
   * without a sound for while the app is on the screen. Made the first time they're needed, and never changed after:
   * they're the person's from then on.
   */
  fun channels(context: Context) {
    val manager = context.getSystemService<NotificationManager>() ?: return
    if (manager.getNotificationChannel(AGENTS) == null) {
      val sound = Uri.parse("${ContentResolver.SCHEME_ANDROID_RESOURCE}://${context.packageName}/${R.raw.murmur}")
      val audio = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()
      manager.createNotificationChannel(
        NotificationChannel(AGENTS, context.getString(R.string.agents), NotificationManager.IMPORTANCE_HIGH).apply {
          description = context.getString(R.string.agents_about)
          setSound(sound, audio)
        },
      )
    }
    if (manager.getNotificationChannel(QUIET) == null) {
      manager.createNotificationChannel(
        NotificationChannel(QUIET, context.getString(R.string.agents_quiet), NotificationManager.IMPORTANCE_HIGH).apply {
          description = context.getString(R.string.agents_quiet_about)
          setSound(null, null)
          enableVibration(false)
        },
      )
    }
  }

  /** A tapped notification (MainActivity's `take`), with the Murmur it's from and the place it opens. */
  const val OPEN = "com.umbrel.murmur.OPEN"
  const val MURMUR = "murmur"
  const val PLACE = "place"
  private const val NONCE = "nonce"

  private const val AGENTS = "agents"
  private const val QUIET = "agents-quiet"
  /** Every note has this id, under a tag of its own Murmur and chat: a newer one for that chat replaces the older. */
  private const val NOTE = 2
}

/** Google hands each note here, still encrypted, whether the app is open or not. */
class Messages : FirebaseMessagingService() {
  override fun onMessageReceived(message: RemoteMessage) {
    // Wait for hand-started Firebase off the main thread (never in Service.onCreate, which runs on main).
    Notifier.whenStarted()
    Notifier.show(this, message.data)
  }

  /** Google renewed this device's token: notify any active page so it registers the new address with Murmur. */
  override fun onNewToken(token: String) {
    Notifier.whenStarted()
    Log.i(TAG, "Notifications: Google renewed this device's token")
    Notifier.tokenRefreshed()
  }
}

/**
 * Seals local secret files with an AES-256-GCM key held in Android's Keystore (in hardware where available).
 * Shared by push subscriptions (`murmur.notifications`) and this device's Anywhere key (`murmur.device`).
 * If the Keystore entry is ever invalidated or broken, `close` deletes the broken alias, generates a fresh key,
 * and retries once; `open` returns null so the caller recovers cleanly.
 */
internal class KeystoreSeal(private val alias: String) : Seal {
  private val lock = Any()

  private fun key(reset: Boolean = false): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    if (reset) {
      runCatching { store.deleteEntry(alias) }
    } else {
      val existing = try {
        store.getKey(alias, null) as? SecretKey
      } catch (_: GeneralSecurityException) {
        runCatching { store.deleteEntry(alias) }
        null
      } catch (_: ProviderException) {
        runCatching { store.deleteEntry(alias) }
        null
      }
      if (existing != null) return existing
    }
    val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
  }

  override fun close(plain: ByteArray): ByteArray = synchronized(lock) {
    fun encrypt(secret: SecretKey): ByteArray {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, secret) }
      return cipher.iv + cipher.doFinal(plain)
    }
    try {
      encrypt(key())
    } catch (e: Exception) {
      if (e is GeneralSecurityException || e is ProviderException) {
        Log.w(TAG, "Keystore key ($alias) unusable (${e.javaClass.simpleName}); regenerating")
        encrypt(key(reset = true))
      } else {
        throw e
      }
    }
  }

  override fun open(sealed: ByteArray): ByteArray? = synchronized(lock) {
    if (sealed.size < 12 + 16) return null
    try {
      Cipher.getInstance("AES/GCM/NoPadding").run {
        init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed.copyOfRange(0, 12)))
        doFinal(sealed, 12, sealed.size - 12)
      }
    } catch (e: Exception) {
      Log.w(TAG, "Sealed data ($alias) couldn't be opened (${e.javaClass.simpleName})")
      null
    }
  }
}

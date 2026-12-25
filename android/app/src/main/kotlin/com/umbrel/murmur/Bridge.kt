// `window.murmurNative`: all the page can ask of the app (src/lib/native.ts is the page's side), and the few things a
// browser gives a page that Android's web view doesn't, filled in so Murmur's own Share, Save and calls work as they
// do in one. Each script runs before the page's own, on the relay's origin alone (Murmur's page or the app's own),
// never on a page from elsewhere that the window is on for a while. It only ever grows, and the page feature-detects
// each part, since the app and a person's Murmur update on their own schedules.

package com.umbrel.murmur

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import kotlinx.serialization.json.JsonPrimitive
import java.util.Locale

object Bridge {
  /** The object a page's scripts post their messages through. */
  const val NAME = "murmurBridge"

  /** A string as a JavaScript literal, or `undefined`. */
  fun quoted(value: String?): String = if (value == null) "undefined" else JsonPrimitive(value).toString()

  /**
   * The device's text size, as the scale the page multiplies its own by (`--device-text-scale` in src/styles.css). It
   * stops at 23/17, what iOS's body text reaches at the largest of its everyday sizes, where a phone's width is as
   * narrow as the page is designed for.
   */
  fun textScale(fontScale: Float): Double = minOf(fontScale.toDouble(), 23.0 / 17)

  fun scale(value: Double): String = "%.3f".format(Locale.ROOT, value)

  /**
   * Whether Google Play installed this app, so its page there is where it's updated. Installed any other way (a build
   * of one's own, another store), there's nowhere the app knows to send the person, and the page is offered nothing.
   */
  fun updatable(context: Context): Boolean = PLAY == try {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      context.packageManager.getInstallSourceInfo(context.packageName).installingPackageName
    } else {
      @Suppress("DEPRECATION")
      context.packageManager.getInstallerPackageName(context.packageName)
    }
  } catch (_: PackageManager.NameNotFoundException) {
    null
  }

  /** Google Play's own package name: the installer when Play installed the app. */
  const val PLAY = "com.android.vending"

  /**
   * How a script posts to the app. Through androidx.webkit's listener, limited to the relay's origin; or, on a web view
   * without it, through an object every frame can see, so it carries a secret that only the window's own page was told.
   */
  fun post(token: String?): String =
    if (token == null) {
      "const post = (message) => { try { bridge.postMessage(JSON.stringify(message)) } catch {} }"
    } else {
      "const post = (message) => { try { bridge.postMessage(${quoted(token)}, JSON.stringify(message)) } catch {} }"
    }

  /**
   * The bridge itself, `<html data-native="android">` and the device's text size before the first paint, and then how
   * the page looks as it changes (Settings › Appearance): the system bars are the page's colour too, and the app's own
   * page matches. `back` is how either page says whose the next Back is. On Murmur's page, `coveredSince` is when the
   * wait for it began (Model's), the clock the cover's mark rises by and the page's own splash keeps, and `settled` is
   * how it says its own screens are up (the moment for the notifications question). On the app's own page, `camera`
   * says it may use the camera (to scan a code), on a device that has one. `update` is there only when the app can be
   * updated from where it came from (`updatable`), `rate` (a rating asked for, MainActivity.rate) only there too and on
   * Murmur's page, and `notifications` only on Murmur's page in a build that has them (Notifications.kt), answered as
   * `share` is (`reply`).
   */
  fun core(token: String?, version: String, id: String, address: String?, look: Map<String, String>, size: Double, since: Long?, camera: Boolean, update: Boolean = false, notifications: Boolean = false): String = """
    (() => {
      const bridge = window.$NAME
      ${post(token)}
      ${if (notifications) ASK else ""}
      Object.defineProperty(window, 'murmurNative', {
        value: Object.freeze({
          platform: 'android',
          version: ${quoted(version)},
          haptic: (kind) => post({ type: 'haptic', kind: String(kind) }),
          openSettings: () => post({ type: 'settings' }),
          update: ${if (update) "() => post({ type: 'update' })" else "undefined"},
          rate: ${if (update && since != null) "() => post({ type: 'rate' })" else "undefined"},
          whole: () => post({ type: 'whole' }),
          back: (ours) => post({ type: 'back', value: !!ours }),
          address: ${quoted(address)},
          coveredSince: ${since ?: "undefined"},
          camera: ${if (camera) "true" else "undefined"},
          settled: ${if (since != null) "() => post({ type: 'settled' })" else "undefined"},
          anywhere: Object.freeze({ id: ${quoted(id.ifEmpty { null })} }),
          ${cards(since != null, notifications)}
          notifications: ${if (notifications) NOTIFICATIONS else "undefined"},
        }),
      })
      // A Murmur from before it knew this app takes it for one opened from the home screen, which is how it should behave.
      try { Object.defineProperty(navigator, 'standalone', { value: true }) } catch {}

      const told = { theme: ${quoted(look["theme"])}, textSize: ${quoted(look["textSize"])} }
      const look = () => post({ type: 'look', value: { theme: document.documentElement.dataset.theme || 'system', textSize: document.documentElement.dataset.textSize || 'default' } })
      const start = () => {
        const html = document.documentElement
        html.dataset.native = 'android'
        html.style.setProperty('--device-text-scale', '${scale(size)}')
        if (told.theme === 'light' || told.theme === 'dark') html.dataset.theme = told.theme
        if (told.textSize && told.textSize !== 'default') html.dataset.textSize = told.textSize
        look()
        new MutationObserver(look).observe(html, { attributes: true, attributeFilter: ['data-theme', 'data-text-size'] })
        // The page's own call on the system bars' colour, over and above its theme (the scanner's camera is always dark).
        let chrome = null
        const said = () => {
          const now = html.dataset.chrome || null
          if (now === chrome) return
          chrome = now
          post({ type: 'chrome', value: now })
        }
        said()
        new MutationObserver(said).observe(html, { attributes: true, attributeFilter: ['data-chrome'] })
      }
      if (document.documentElement) start()
      else {
        const waiting = new MutationObserver(() => {
          if (!document.documentElement) return
          waiting.disconnect()
          start()
        })
        waiting.observe(document, { childList: true })
      }

      // A screen of an app isn't a document to pinch and zoom. Its words follow the device's text size instead.
      addEventListener('DOMContentLoaded', () => {
        const viewport = document.querySelector('meta[name="viewport"]')
        if (viewport && !/user-scalable/.test(viewport.content)) viewport.content += ', user-scalable=no'
      })

      // The page has drawn its first screen, its own splash included: the cover can lift. Something in #root isn't yet
      // something on the screen: Murmur puts a strip only the desktop app shows there first, and a page's first frame
      // can be most of a second behind its first render. So it's the page's first paint of anything real (a mark, some
      // words) that says so, once #root has something to see; where paint timing isn't told, #root alone. (A page with
      // no #root at all, an error, is shown a moment after it has loaded: Page's onPageFinished.)
      const drawn = () => {
        const root = document.getElementById('root')
        return !!root && (root.innerText.trim() !== '' || [...root.querySelectorAll('svg, img, canvas, video')].some((e) => e.getClientRects().length > 0))
      }
      let mounted = false
      let painted = false
      let said = false
      const ready = () => {
        if (!mounted || !painted || said) return
        said = true
        requestAnimationFrame(() => requestAnimationFrame(() => post({ type: 'ready' })))
      }
      try {
        if (!PerformanceObserver.supportedEntryTypes.includes('paint')) throw new Error('no paint timing')
        new PerformanceObserver((list, observer) => {
          // (The first paint of anything at all, said too: under a cover that's only Murmur's colour, the colour the page
          // paints first, that's enough, and the app's own page's flock rises out of it from its first frame.)
          if (list.getEntries().some((entry) => entry.name === 'first-paint')) post({ type: 'painted' })
          if (!list.getEntries().some((entry) => entry.name === 'first-contentful-paint')) return
          post({ type: 'contentful' })
          observer.disconnect()
          painted = true
          ready()
        }).observe({ type: 'paint', buffered: true })
      } catch {
        painted = true
      }
      addEventListener('DOMContentLoaded', () => {
        const look = () => {
          if (!drawn()) return false
          mounted = true
          ready()
          return true
        }
        if (look()) return
        const waiting = new MutationObserver(() => {
          if (look()) waiting.disconnect()
        })
        // (Shown by a style as well as added: a part of the page that was waiting is unhidden.)
        waiting.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] })
      })
    })()
  """.trimIndent()

  /**
   * Whether a page is told it may use the camera (`camera` on the bridge): only the app's own page (to scan a code), and
   * only on a device that both says it has a camera and has one to show now.
   */
  fun offersCamera(murmurPage: Boolean, feature: Boolean, cameras: Int): Boolean = !murmurPage && feature && cameras > 0

  /** The device's text size changed while the page was open: set again, and said as a resize so it's measured again. */
  fun rescale(size: Double): String =
    "document.documentElement.style.setProperty('--device-text-scale', '${scale(size)}'); dispatchEvent(new Event('resize'))"

  /**
   * Sharing, which Android's web view doesn't have. Each file goes to the app (`/__app/api/share`, Files.kt), then the
   * app puts up the system's share sheet with them, or with the words and link when there are none. It resolves once
   * the sheet is up, and fails as a browser's does when it couldn't be shown.
   */
  fun share(token: String?): String = """
    (() => {
      const bridge = window.$NAME
      ${post(token)}
      const waiting = new Map()
      const answered = (answer) => {
        const done = waiting.get(answer?.id)
        if (!done) return
        waiting.delete(answer.id)
        done(answer.ok)
      }
      try { bridge.addEventListener('message', (event) => { try { answered(JSON.parse(event.data)) } catch {} }) } catch {}
      addEventListener('murmur:answer', (event) => answered(event.detail))
      const fail = () => new DOMException('Share canceled', 'AbortError')
      const has = (data) => !!data && (data.files?.length > 0 || !!data.text || !!data.url || !!data.title)
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: (data) => has(data) })
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: async (data = {}) => {
          if (!has(data)) throw new TypeError('Nothing to share')
          const files = [...(data.files || [])]
          const batch = files.length ? crypto.randomUUID() : ''
          for (const file of files) {
            // (Not URLSearchParams, whose spaces are "+", which the relay reads as itself.)
            const query = `batch=${'$'}{batch}&name=${'$'}{encodeURIComponent(file.name || '')}&type=${'$'}{encodeURIComponent(file.type || '')}`
            const sent = await fetch('/__app/api/share?' + query, { method: 'PUT', body: file }).catch(() => null)
            if (!sent?.ok) throw fail()
          }
          const id = crypto.randomUUID()
          const ok = await new Promise((resolve) => {
            waiting.set(id, resolve)
            post({ type: 'share', id, batch, title: data.title == null ? '' : String(data.title), text: data.text == null ? '' : String(data.text), url: data.url == null ? '' : String(data.url) })
          })
          if (!ok) throw fail()
        },
      })
    })()
  """.trimIndent()

  /**
   * Saving, which a web view can't do by itself, for an `<a download>` clicked or `.click()`ed. One at a `blob:` or
   * `data:` address (what the page made itself) is read here and handed to the app (`/__app/api/save`, Files.kt). One at
   * the relay's own address is handed over as its address and the name the page gave it, for the app to fetch (Files.kt):
   * the web view's own download doesn't say that name. Either way it lands in Downloads.
   */
  fun save(token: String?): String = """
    (() => {
      const bridge = window.$NAME
      ${post(token)}
      const named = (a) => a instanceof HTMLAnchorElement && a.hasAttribute('download')
      const made = (a) => named(a) && /^(blob|data):/i.test(a.href)
      // (A blob: address made here has this page's origin too, but only the page can read it.)
      const ours = (a) => named(a) && /^https?:/i.test(a.href) && URL.canParse(a.href) && new URL(a.href).origin === location.origin
      const save = (a) => {
        if (ours(a)) return post({ type: 'download', url: a.href, name: a.getAttribute('download') || '' })
        // (Started at once: a page often lets go of the address as soon as it has clicked it.)
        const reading = fetch(a.href).then((answer) => answer.blob())
        const name = a.getAttribute('download') || ''
        reading
          .then((blob) => fetch(`/__app/api/save?name=${'$'}{encodeURIComponent(name)}&type=${'$'}{encodeURIComponent(blob.type || '')}`, { method: 'PUT', body: blob }))
          .then((answer) => { if (!answer.ok) throw new Error() })
          .catch(() => post({ type: 'unsaved' }))
      }
      document.addEventListener('click', (event) => {
        const a = event.target instanceof Element ? event.target.closest('a') : null
        if (!(made(a) || ours(a)) || event.defaultPrevented) return
        event.preventDefault()
        save(a)
      }, true)
      // One clicked by a script without ever being put on the page.
      const click = HTMLAnchorElement.prototype.click
      HTMLAnchorElement.prototype.click = function () {
        if (!this.isConnected && (made(this) || ours(this))) return save(this)
        return click.call(this)
      }
    })()
  """.trimIndent()

  /**
   * Whether the page has the microphone, which Android's web view doesn't say: every audio track `getUserMedia` hands
   * over (and its clones) is followed until it has ended or been stopped. It's what keeps a call going with the app off
   * the screen (CallService).
   */
  fun listening(token: String?): String = """
    (() => {
      const bridge = window.$NAME
      ${post(token)}
      const devices = navigator.mediaDevices
      if (!devices?.getUserMedia) return
      const live = new Set()
      let said = false
      const say = () => {
        if (said === live.size > 0) return
        said = live.size > 0
        post({ type: 'listening', value: said })
      }
      const follow = (track) => {
        if (track.kind !== 'audio' || track.readyState === 'ended' || live.has(track)) return
        live.add(track)
        const end = () => { live.delete(track); say() }
        track.addEventListener('ended', end)
        const stop = track.stop
        track.stop = function () { stop.call(this); end() }
        const clone = track.clone
        track.clone = function () { const copy = clone.call(this); follow(copy); return copy }
        say()
      }
      const get = devices.getUserMedia.bind(devices)
      devices.getUserMedia = async (constraints) => {
        const stream = await get(constraints)
        stream.getAudioTracks().forEach(follow)
        return stream
      }
      const copy = MediaStream.prototype.clone
      MediaStream.prototype.clone = function () {
        const made = copy.call(this)
        if (this.getAudioTracks().some((track) => live.has(track))) made.getAudioTracks().forEach(follow)
        return made
      }
    })()
  """.trimIndent()

  /**
   * How the page asks the app something and waits (`notifications`): a promise that the app's answer, `{id, value}` (Page's
   * `reply`), resolves, by the listener's reply or, on a web view without it, the event `reply` dispatches.
   */
  private val ASK = """
    const waiting = new Map()
    const answered = (answer) => {
      const done = answer && 'value' in answer ? waiting.get(answer.id) : undefined
      if (!done) return
      waiting.delete(answer.id)
      done(answer.value)
    }
    try { bridge.addEventListener('message', (event) => { try { answered(JSON.parse(event.data)) } catch {} }) } catch {}
    addEventListener('murmur:answer', (event) => answered(event.detail))
    const ask = (message) => new Promise((resolve) => {
      const id = crypto.randomUUID()
      waiting.set(id, resolve)
      post({ ...message, type: 'notifications', id })
    })
  """.trimIndent()

  internal fun cards(murmur: Boolean, notifications: Boolean) = """
    call: ${if (murmur) "(now) => post({ type: 'call', now })" else "undefined"},
    callResult: ${if (murmur) "(result) => post({ type: 'callResult', result })" else "undefined"},
    working: ${if (murmur && notifications) WORKING else "undefined"},
  """.trimIndent()

  /** The page keeps the id its Murmur gave this subscription. Include it on the way off screen,
   * even when the subscription was made after the last change of work. */
  private val WORKING = """
    (() => {
      let latest
      const say = (cached) => {
        if (!latest) return
        let device
        try { device = localStorage.getItem('murmur:notifications-device') } catch {}
        post({ type: 'working', now: latest, device, cached })
      }
      document.addEventListener('visibilitychange', () => say(true))
      return (now) => { latest = JSON.parse(JSON.stringify(now)); say(false) }
    })()
  """.trimIndent()

  fun pressed(action: String, key: String?, since: Long, attempt: String): String =
    "dispatchEvent(new CustomEvent('murmur:call', { detail: { action: ${quoted(action)}, key: ${quoted(key)}, since: $since, attempt: ${quoted(attempt)} } }))"

  /** Notifications with the app closed, as iOS's bridge has them (docs/IOS.md, "The bridge"). */
  private const val NOTIFICATIONS =
    "Object.freeze({ permission: () => ask({ call: 'permission' }), request: () => ask({ call: 'request' }), subscribe: (key) => ask({ call: 'subscribe', key: String(key) }) })"

  /** An answer the page waits on (`ask`), for a web view that can't reply through androidx.webkit's listener. */
  fun reply(answer: String): String = "dispatchEvent(new CustomEvent('murmur:answer', { detail: $answer }))"

  /** Something the page listens for on window (`murmur:notifications`: what the device says may have changed). */
  fun event(name: String): String = "dispatchEvent(new Event(${quoted(name)}))"

  /** Only a page that understands the shortcut takes the event. */
  const val CALL_AGENT = """
    if (dispatchEvent(new Event('murmur:call-agent', { cancelable: true })))
      alert('Update your Murmur to call from this shortcut.')
  """

  /** A place for Murmur's page to go to by itself. True when it does: only a page that knows how takes the event. */
  fun open(path: String): String = "!dispatchEvent(new CustomEvent('murmur:open', { detail: ${quoted(path)}, cancelable: true }))"

  /** Back, for a page that said the next one is its own (`back` on the bridge). True when it had a use for it. */
  const val BACK = "!dispatchEvent(new Event('murmur:back', { cancelable: true }))"

  /** An answer to a page's question (a share), for a web view that can't reply through androidx.webkit's listener. */
  fun answer(id: String, ok: Boolean): String =
    "dispatchEvent(new CustomEvent('murmur:answer', { detail: { id: ${quoted(id)}, ok: $ok } }))"
}

// Dev only: Murmur's own app (an iPhone), made up, so what's only the app's can
// be seen in a browser. Add to any address:
//   ?native=ios                     the app, and nothing more: what it does differently from a browser (?native=android: the Android one)
//   ?native-notifications=granted   allowed: they come on by themselves
//   ?native-notifications=denied    turned off in the device's Settings
//   ?native-notifications=default   not asked yet (the app asks at first open; turning them on here asks, and is allowed)
//   ?native-notifications=failing   allowed, but the device can't get an address for them
// The two go together (?native=android&native-notifications=granted). Notifications' address goes nowhere, so Murmur's
// server says a push failed, once per note. Read as the page loads; moving about the app takes it off the address, so
// a reload after that is a browser again.
// Imported by native.ts, so it's there before the bridge is read, in a bundle
// too. In a production build none of it is.

import type { MurmurNative } from './native'

type Permission = 'default' | 'granted' | 'denied'

if (import.meta.env.DEV && typeof window !== 'undefined' && !window.murmurNative) {
  const params = new URLSearchParams(window.location?.search)
  const app = params.get('native')
  const asked = params.get('native-notifications')
  const notifying = asked === 'granted' || asked === 'denied' || asked === 'default' || asked === 'failing'
  if (app === 'ios' || app === 'android' || notifying) {
    const platform = app === 'android' ? 'android' : 'ios'
    let permission: Permission = asked === 'failing' ? 'granted' : (asked as Permission)
    const b64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    // A key a browser could have made, so Murmur's server takes it.
    const keys = notifying
      ? crypto.subtle
          .generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
          .then(async (pair) => ({ p256dh: b64(await crypto.subtle.exportKey('raw', pair.publicKey)), auth: b64(crypto.getRandomValues(new Uint8Array(16))) }))
      : undefined
    const bridge: MurmurNative = {
      platform,
      version: 'dev',
      // Inspect the snapshots with a listener, without printing private words.
      working: (detail) => void window.dispatchEvent(new CustomEvent('mock:working', { detail })),
      callResult: (detail) => void window.dispatchEvent(new CustomEvent('mock:callResult', { detail })),
      call: (detail) => void window.dispatchEvent(new CustomEvent('mock:call', { detail })),
      haptic: (kind) => console.debug(`haptic: ${kind}`),
      openSettings: () => console.debug('opens Settings › Murmur'),
      settled: () => console.debug('settled: Murmur is on screen'),
      // (To press it: dispatchEvent(new Event('murmur:back', { cancelable: true })).)
      ...(platform === 'android' && { back: (ours) => console.debug(`back: ${ours ? 'Murmur’s' : 'leaves Murmur'}`) }),
      // A device of its own, so a made-up phone in Settings › Devices can be this one.
      anywhere: { id: '0'.repeat(64) },
      // The device's own question would come up; here it's only said, a moment later.
      rate: () => {
        console.debug('rate: the store asks for a rating')
        setTimeout(() => window.dispatchEvent(new Event('murmur:rate')), 600)
      },
      ...(notifying && {
        notifications: {
          permission: async () => permission,
          request: async () => (permission = permission === 'default' ? 'granted' : permission),
          subscribe: async () =>
            asked === 'failing' ? null : { endpoint: `https://push.invalid/apns/${'0'.repeat(64)}/dev`, keys: (await keys)! },
        },
      }),
    }
    window.murmurNative = bridge
    document.documentElement.dataset.native = platform
    // As the app does when it's back in front.
    if (notifying)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') window.dispatchEvent(new Event('murmur:notifications'))
      })
  }
}

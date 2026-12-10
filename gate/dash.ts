// The relays' dashboard: how much Murmur's relays are used, a day at a time (stats.ts).
//
//   GET /            one page, everything in it: no script, style or font from anywhere else
//   GET /stats.json  the days as they're kept
//
// It asks nobody for a secret. It's never on the open internet: index.ts gives it
// its own listener, on 127.0.0.1 unless told another private address
// (GATE_DASH_HOST), apart from the list's own. Reach it through an SSH tunnel or
// a private network. Even so it holds only counts.

import type http from 'node:http'
import { isIP } from 'node:net'
import type { Stats } from './stats.ts'

function isPrivateIpv4(ip: string) {
  const [a, b] = ip.split('.').map(Number)
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254)
  )
}

function isLocalHost(hostHeader: string | undefined) {
  if (!hostHeader) return true
  if (!URL.canParse(`http://${hostHeader}`)) return false
  const name = new URL(`http://${hostHeader}`).hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!name) return false
  const family = isIP(name)
  if (family === 4) return isPrivateIpv4(name)
  if (family === 6) {
    if (name === '::1') return true
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(name)
    if (mapped) return isPrivateIpv4(mapped[1])
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(name)
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16)
      const lo = parseInt(mappedHex[2], 16)
      return isPrivateIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`)
    }
    const first = parseInt(name.split(':')[0] || '0', 16)
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80
  }
  return !name.includes('.') || /\.(localhost|local|ts\.net)$/.test(name)
}

export function createDash(stats: Pick<Stats, 'snapshot'>) {
  return function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const headers = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "frame-ancestors 'none'",
    }
    if (!isLocalHost(req.headers.host)) {
      res.writeHead(403, headers).end()
      return
    }
    const path = (req.url ?? '/').split('?')[0]
    if (req.method === 'GET' && path === '/stats.json') {
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify(stats.snapshot()))
    } else if (req.method === 'GET' && path === '/') {
      res
        .writeHead(200, {
          ...headers,
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; frame-ancestors 'none'",
        })
        .end(PAGE)
    } else {
      res.writeHead(404, headers).end()
    }
  }
}

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>Murmur’s relays</title>
<style>
:root {
  color-scheme: light;
  --bg: #fbfbfa;
  --card: #ffffff;
  --ink: #191919;
  --ink-2: #5f5f5c;
  --ink-3: #8d8d89;
  --rule: #ebebe8;
  --grid: #f0f0ed;
  --s1: #257de0;
  --s2: #f47230;
  --s3: #00b894;
  --hover: rgba(25, 25, 25, 0.04);
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --bg: #121212;
    --card: #191919;
    --ink: #efefef;
    --ink-2: #a3a3a0;
    --ink-3: #74746f;
    --rule: #262626;
    --grid: #222222;
    --s1: #338ced;
    --s2: #e76624;
    --s3: #00a888;
    --hover: rgba(255, 255, 255, 0.05);
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font: 15px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
  font-feature-settings: "tnum" 1;
  -webkit-font-smoothing: antialiased;
}
main { max-width: 1080px; margin: 0 auto; padding: 56px 32px 72px; }
header { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px; flex-wrap: wrap; margin-bottom: 40px; }
h1 { font-size: 28px; line-height: 1.15; font-weight: 650; letter-spacing: -0.02em; margin: 0 0 6px; }
.sub { color: var(--ink-2); margin: 0; }
.range { display: inline-flex; background: var(--rule); border-radius: 10px; padding: 3px; }
.range button {
  appearance: none; border: 0; background: transparent; color: var(--ink-2);
  font: inherit; font-size: 13px; font-weight: 550; padding: 5px 14px; border-radius: 7px; cursor: pointer;
}
.range button[aria-pressed="true"] { background: var(--card); color: var(--ink); box-shadow: 0 1px 2px rgba(0,0,0,0.08); }
.tiles { display: grid; grid-template-columns: repeat(4, 1fr); gap: 1px; background: var(--rule); border: 1px solid var(--rule); border-radius: 16px; overflow: hidden; margin-bottom: 20px; }
.tile { background: var(--card); padding: 22px 24px 24px; min-width: 0; }
.tile .label { color: var(--ink-2); font-size: 13px; margin-bottom: 10px; }
.tile .value { font-size: 34px; line-height: 1.05; font-weight: 600; letter-spacing: -0.025em; }
.tile .note { color: var(--ink-3); font-size: 13px; margin-top: 8px; }
.relays { display: flex; flex-direction: column; gap: 4px; }
.relays .row { display: flex; align-items: baseline; gap: 10px; }
.relays .row .value { font-size: 26px; }
.relays + .note { margin-top: 10px; }
.relays .name { color: var(--ink-2); font-size: 13px; min-width: 2.6em; display: inline-flex; align-items: center; gap: 6px; }
.key { display: inline-block; width: 10px; height: 2px; border-radius: 1px; background: currentColor; }
.derived { margin: 0 0 48px; padding: 0 4px; color: var(--ink-2); max-width: 760px; }
.derived strong { color: var(--ink); font-weight: 600; }
.charts { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
.chart { background: var(--card); border: 1px solid var(--rule); border-radius: 16px; padding: 22px 22px 14px; min-width: 0; position: relative; }
.chart h2 { font-size: 15px; font-weight: 600; margin: 0; letter-spacing: -0.005em; }
.chart .caption { color: var(--ink-3); font-size: 13px; margin: 2px 0 0; }
.chart.wide { grid-column: 1 / -1; }
.legend { display: flex; gap: 16px; margin: 12px 0 0; color: var(--ink-2); font-size: 13px; flex-wrap: wrap; }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.plot { margin-top: 10px; position: relative; touch-action: pan-y; }
.plot svg { display: block; width: 100%; overflow: visible; }
.plot text { fill: var(--ink-3); font-size: 11px; }
.tip {
  position: absolute; top: 0; pointer-events: none; background: var(--card); border: 1px solid var(--rule);
  border-radius: 10px; padding: 8px 11px; font-size: 12px; line-height: 1.45; box-shadow: 0 6px 20px rgba(0,0,0,0.08);
  white-space: nowrap; opacity: 0; transition: opacity 120ms ease-out; z-index: 2;
}
.tip.on { opacity: 1; }
.tip .when { color: var(--ink-3); margin-bottom: 3px; }
.tip .line { display: flex; align-items: center; gap: 7px; }
.tip strong { font-weight: 600; }
.tip .of { color: var(--ink-2); }
.tip .extra { color: var(--ink-3); margin-top: 3px; }
.empty { color: var(--ink-3); padding: 48px 0; text-align: center; }
footer { margin-top: 48px; color: var(--ink-3); font-size: 13px; display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
footer a { color: inherit; }
@media (max-width: 860px) {
  .tiles { grid-template-columns: 1fr 1fr; }
  .charts { grid-template-columns: 1fr; }
}
@media (max-width: 520px) {
  main { padding: 32px 18px 48px; }
  header { margin-bottom: 28px; }
  h1 { font-size: 24px; }
  .tile { padding: 18px 18px 20px; }
  .tile .value { font-size: 28px; }
  .relays .row .value { font-size: 22px; }
  .derived { margin-bottom: 32px; }
  .chart { padding: 18px 16px 10px; }
}
@media (prefers-reduced-motion: reduce) { .tip { transition: none; } }
</style>
</head>
<body>
<main>
  <header>
    <div>
      <h1>Murmur’s relays</h1>
      <p class="sub" id="when">&nbsp;</p>
    </div>
    <div class="range" role="group" aria-label="Days shown">
      <button type="button" data-days="30" aria-pressed="true">30 days</button>
      <button type="button" data-days="90" aria-pressed="false">90 days</button>
    </div>
  </header>

  <section class="tiles" aria-label="Today">
    <div class="tile"><div class="label">Murmurs with a device</div><div class="value" id="murmurs">–</div><div class="note" id="murmurs-note">&nbsp;</div></div>
    <div class="tile"><div class="label">Devices</div><div class="value" id="devices">–</div><div class="note" id="devices-note">&nbsp;</div></div>
    <div class="tile"><div class="label">Connected now</div><div class="relays" id="connected"><div class="value">–</div></div><div class="note" id="connected-note">&nbsp;</div></div>
    <div class="tile"><div class="label">Carried today</div><div class="value" id="carried">–</div><div class="note" id="carried-note">&nbsp;</div></div>
  </section>
  <p class="derived" id="derived">&nbsp;</p>

  <section class="charts">
    <div class="chart"><h2>Murmurs and devices</h2><p class="caption">Vouched for, at the end of each day</p><div class="legend" id="l-people"></div><div class="plot" id="c-people"></div></div>
    <div class="chart"><h2>New Murmurs</h2><p class="caption">Vouching for the first time, each day</p><div class="plot" id="c-new"></div></div>
    <div class="chart"><h2>Data carried</h2><p class="caption">Passed on to devices, each day</p><div class="legend" id="l-bytes"></div><div class="plot" id="c-bytes"></div></div>
    <div class="chart"><h2>Carried for each connected at the peak</h2><p class="caption">The day’s data ÷ the most connected at once, Murmurs too. Not per device: more come and go than are on at once</p><div class="plot" id="c-each"></div></div>
    <div class="chart"><h2>Most connected at once</h2><p class="caption">Murmurs and devices, as reported each minute. All relays adds them up at the same minute: one on two relays counts twice</p><div class="legend" id="l-peak"></div><div class="plot" id="c-peak"></div></div>
    <div class="chart"><h2>Let in and turned away</h2><p class="caption">The doors’ answers to the relays, each day</p><div class="legend" id="l-door"></div><div class="plot" id="c-door"></div></div>
    <div class="chart wide"><h2>Packets not passed on</h2><p class="caption">The share a relay couldn’t pass on: nobody by that id was connected to it, or they couldn’t keep up</p><div class="legend" id="l-drop"></div><div class="plot" id="c-drop"></div></div>
  </section>

  <footer>
    <span>Counts by day only. No id, address or single Murmur is ever kept.</span>
    <a href="/stats.json">stats.json</a>
  </footer>
</main>
<script>
(() => {
  const COLORS = ['var(--s1)', 'var(--s2)', 'var(--s3)']
  const $ = (id) => document.getElementById(id)
  let data = null
  let span = 30

  const whole = new Intl.NumberFormat('en')
  const num = (n) => whole.format(Math.round(n))
  function bytes(n) {
    const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB']
    let i = 0
    while (n >= 1000 && i < units.length - 1) { n /= 1000; i++ }
    return (i === 0 || n >= 100 ? Math.round(n) : n >= 10 ? n.toFixed(1) : n.toFixed(2)) + ' ' + units[i]
  }
  const dayName = (day, long) => new Date(day + 'T00:00:00Z').toLocaleDateString('en', { timeZone: 'UTC', day: 'numeric', month: 'short', ...(long ? { weekday: 'short' } : {}) })
  function pct(n) {
    const p = n * 100
    return (p >= 10 ? Math.round(p) : p >= 1 ? +p.toFixed(1) : +p.toFixed(2)) + '%'
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')
  const sum = (xs) => xs.reduce((a, b) => a + b, 0)

  /** Every day in the span, oldest first, with gaps filled in so a quiet day shows as one. */
  function daysShown() {
    const byDay = new Map(data.days.map((d) => [d.day, d]))
    const last = data.days.length ? data.days[data.days.length - 1].day : new Date(data.now).toISOString().slice(0, 10)
    const end = Date.parse(last + 'T00:00:00Z')
    const out = []
    for (let i = span - 1; i >= 0; i--) {
      const day = new Date(end - i * 86400000).toISOString().slice(0, 10)
      out.push(byDay.get(day) || { day, missing: true, murmurs: null, withDevices: null, devices: null, newMurmurs: 0, claims: 0, refusedClaims: 0, peakConnected: null, perRelay: {} })
    }
    // Before the first day kept there's nothing to say, rather than zero.
    const first = data.days.length ? data.days[0].day : last
    return out.filter((d) => d.day >= first)
  }
  const relayNames = () => Object.keys(data.relays).sort()
  const colorOf = (name) => COLORS[relayNames().indexOf(name) % COLORS.length]

  /** A tidy top for the axis, and the steps up to it. */
  function ticks(max) {
    if (!(max > 0)) return [0, 1]
    const raw = max / 3
    const mag = Math.pow(10, Math.floor(Math.log10(raw)))
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)
    const out = []
    for (let v = 0; v <= max + step * 0.001; v += step) out.push(v)
    if (out[out.length - 1] < max) out.push(out[out.length - 1] + step)
    return out
  }

  /**
   * One chart: lines (kind 'line') or bars stacked (kind 'bar'), over days.
   * series: [{ name, color, values }] with null for a day with nothing known.
   * extra(i), if given, is a line more for the day in the tip.
   */
  function chart(el, days, series, kind, fmt, extra) {
    const width = Math.max(260, el.clientWidth)
    const height = width < 420 ? 170 : 200
    const pad = { top: 8, right: 4, bottom: 24, left: 0 }
    const totals = days.map((_, i) => kind === 'bar' ? sum(series.map((s) => s.values[i] || 0)) : Math.max(0, ...series.map((s) => s.values[i] || 0)))
    const ys = ticks(Math.max(...totals, 0))
    const top = ys[ys.length - 1]
    // Room on the left for the longest label on the axis.
    pad.left = Math.max(...ys.map((v) => fmt(v).length)) * 6.4 + 10
    const w = width - pad.left - pad.right
    const h = height - pad.top - pad.bottom
    const n = days.length
    const band = w / Math.max(n, 1)
    const x = (i) => pad.left + band * (i + 0.5)
    const y = (v) => pad.top + h - (v / top) * h
    let svg = '<svg viewBox="0 0 ' + width + ' ' + height + '" height="' + height + '" role="img" aria-label="' + esc(el.dataset.label || '') + '">'
    for (const v of ys) {
      svg += '<line x1="' + pad.left + '" x2="' + (width - pad.right) + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="var(' + (v === 0 ? '--rule' : '--grid') + ')" stroke-width="1"/>'
      svg += '<text x="' + (pad.left - 10) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + esc(fmt(v)) + '</text>'
    }
    // A few dates along the bottom: the first, the last, and evenly between.
    const marks = n <= 1 ? [0] : width < 420 ? [0, n - 1] : [0, Math.round((n - 1) / 3), Math.round((2 * (n - 1)) / 3), n - 1]
    for (const i of [...new Set(marks)]) {
      const anchor = n > 1 && i === 0 ? 'start' : n > 1 && i === n - 1 ? 'end' : 'middle'
      const at = anchor === 'start' ? pad.left : anchor === 'end' ? width - pad.right : x(i)
      svg += '<text x="' + at + '" y="' + (height - 6) + '" text-anchor="' + anchor + '">' + esc(dayName(days[i].day)) + '</text>'
    }
    if (kind === 'bar') {
      const bw = Math.max(1, Math.min(18, band - Math.max(2, band * 0.28)))
      days.forEach((_, i) => {
        let base = 0
        series.forEach((s, k) => {
          const v = s.values[i] || 0
          if (!v) return
          const y0 = y(base), y1 = y(base + v)
          // 2px of the card between stacked pieces; the top piece keeps rounded corners.
          const gap = base > 0 ? 2 : 0
          const hh = Math.max(1, y0 - y1 - gap)
          const isTop = !series.slice(k + 1).some((t) => t.values[i])
          const r = isTop ? Math.min(3, bw / 2, hh) : 0
          const left = x(i) - bw / 2
          const yt = y0 - gap - hh
          svg += r ? '<path d="M' + left + ',' + (y0 - gap) + 'V' + (yt + r) + 'Q' + left + ',' + yt + ' ' + (left + r) + ',' + yt + 'H' + (left + bw - r) + 'Q' + (left + bw) + ',' + yt + ' ' + (left + bw) + ',' + (yt + r) + 'V' + (y0 - gap) + 'Z" fill="' + s.color + '"/>'
                   : '<rect x="' + left + '" y="' + yt + '" width="' + bw + '" height="' + hh + '" fill="' + s.color + '"/>'
          base += v
        })
      })
    } else {
      for (const s of series) {
        let d = ''
        let pen = false
        s.values.forEach((v, i) => {
          if (v == null) { pen = false; return }
          d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(v).toFixed(1)
          pen = true
        })
        svg += '<path d="' + d + '" fill="none" stroke="' + s.color + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>'
        // The last point is marked, so where it stands now is plain.
        const lastI = s.values.map((v, i) => v == null ? -1 : i).filter((i) => i >= 0).pop()
        if (lastI !== undefined) svg += '<circle cx="' + x(lastI) + '" cy="' + y(s.values[lastI]) + '" r="3.5" fill="' + s.color + '" stroke="var(--card)" stroke-width="2"/>'
      }
    }
    svg += '<line class="cross" x1="0" x2="0" y1="' + pad.top + '" y2="' + (pad.top + h) + '" stroke="var(--ink-3)" stroke-width="1" stroke-dasharray="2 3" visibility="hidden"/>'
    svg += '<rect class="band" x="0" y="' + pad.top + '" width="' + band + '" height="' + h + '" fill="var(--hover)" visibility="hidden" rx="3"/>'
    svg += '</svg>'
    el.innerHTML = svg + '<div class="tip"></div>'
    const svgEl = el.querySelector('svg')
    const tip = el.querySelector('.tip')
    const cross = svgEl.querySelector(kind === 'bar' ? '.band' : '.cross')
    function show(clientX) {
      const box = svgEl.getBoundingClientRect()
      if (!box.width) return
      const px = (clientX - box.left) * (width / box.width)
      const i = Math.max(0, Math.min(n - 1, Math.floor((px - pad.left) / band)))
      if (kind === 'bar') { cross.setAttribute('x', x(i) - band / 2); } else { cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)) }
      cross.setAttribute('visibility', 'visible')
      tip.replaceChildren()
      const when = document.createElement('div')
      when.className = 'when'
      when.textContent = dayName(days[i].day, true)
      tip.append(when)
      for (const s of series) {
        const line = document.createElement('div')
        line.className = 'line'
        const key = document.createElement('span')
        key.className = 'key'
        key.style.color = s.color
        const value = document.createElement('strong')
        value.textContent = s.values[i] == null ? '–' : fmt(s.values[i], true)
        const of = document.createElement('span')
        of.className = 'of'
        of.textContent = s.name
        line.append(key, value, of)
        tip.append(line)
      }
      const more = extra && extra(i)
      if (more) {
        const line = document.createElement('div')
        line.className = 'extra'
        line.textContent = more
        tip.append(line)
      }
      tip.classList.add('on')
      const at = (x(i) / width) * box.width
      const tw = tip.offsetWidth
      tip.style.left = Math.max(0, Math.min(box.width - tw, at + 12 + tw > box.width ? at - tw - 12 : at + 12)) + 'px'
    }
    function hide() { tip.classList.remove('on'); cross.setAttribute('visibility', 'hidden') }
    svgEl.addEventListener('pointermove', (e) => show(e.clientX))
    svgEl.addEventListener('pointerdown', (e) => show(e.clientX))
    svgEl.addEventListener('pointerleave', hide)
  }

  function legend(el, series) {
    el.replaceChildren(...series.map((s) => {
      const item = document.createElement('span')
      const key = document.createElement('span')
      key.className = 'key'
      key.style.color = s.color
      item.append(key, document.createTextNode(s.name))
      return item
    }))
  }

  function render() {
    if (!data) return
    const days = daysShown()
    const today = data.days[data.days.length - 1]
    const names = relayNames()
    const updated = new Date(data.now)
    $('when').textContent = updated.toLocaleDateString('en', { weekday: 'long', day: 'numeric', month: 'long' }) + ' · ' + updated.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

    if (today) {
      $('murmurs').textContent = num(today.withDevices ?? 0)
      $('murmurs-note').textContent = num(today.murmurs) + ' vouched in all' + (today.newMurmurs ? ', ' + num(today.newMurmurs) + ' new today' : '')
      $('devices').textContent = num(today.devices)
      $('devices-note').textContent = today.claims ? num(today.claims) + ' added with a code today' : 'None added with a code today'
      const carried = sum(Object.values(today.perRelay).map((r) => r.bytesOut))
      $('carried').textContent = bytes(carried)
      const turned = sum(Object.values(today.perRelay).map((r) => r.turnedAway))
      $('carried-note').textContent = num(sum(Object.values(today.perRelay).map((r) => r.admitted))) + ' let in, ' + num(turned) + ' turned away'
    }

    const box = $('connected')
    box.replaceChildren()
    if (!names.length) box.innerHTML = '<div class="value">–</div>'
    for (const name of names) {
      const r = data.relays[name]
      const fresh = data.now - r.at < 3 * 60000 && r.connected != null
      const row = document.createElement('div')
      row.className = 'row'
      const label = document.createElement('span')
      label.className = 'name'
      const key = document.createElement('span')
      key.className = 'key'
      key.style.color = colorOf(name)
      label.append(key, document.createTextNode(name))
      const value = document.createElement('span')
      value.className = 'value'
      value.textContent = fresh ? num(r.connected) : '–'
      row.append(label, value)
      if (!fresh) {
        const note = document.createElement('span')
        note.className = 'note'
        note.style.margin = '0'
        const atDate = new Date(r.at)
        const time = atDate.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
        const when = atDate.toDateString() === updated.toDateString()
          ? time
          : atDate.toLocaleDateString('en', { day: 'numeric', month: 'short' }) + ', ' + time
        note.textContent = 'not heard from since ' + when
        row.append(note)
      }
      box.append(row)
    }
    const peakToday = today && today.peakConnected
    $('connected-note').textContent = peakToday != null ? 'Most at once today: ' + num(peakToday) : '\u00a0'

    // Data carried for each device vouched for, a day. Today isn't over, so it counts only when it's all there is.
    const full = days.filter((d) => !d.missing && d !== today)
    const over = full.length ? full : days.filter((d) => !d.missing)
    const carriedAll = sum(over.map((d) => sum(Object.values(d.perRelay).map((r) => r.bytesOut))))
    const deviceDays = sum(over.map((d) => d.devices || 0))
    $('derived').innerHTML = deviceDays
      ? 'Each device took about <strong>' + esc(bytes(carriedAll / deviceDays)) + '</strong> a day through a relay, over ' + (over.length === 1 ? 'one day' : 'the last ' + over.length + ' days') + '. A device connected directly to its Murmur sends almost nothing through a relay, so a low number means most are connected directly.'
      : 'Nothing has been carried yet. A device connected directly to its Murmur sends almost nothing through a relay.'

    // What one day carried, all relays, and the most connected at once that day.
    const carriedOn = (d) => d.missing ? null : sum(Object.values(d.perRelay).map((r) => r.bytesOut || 0))
    const each = (d) => d.peakConnected > 0 ? carriedOn(d) / d.peakConnected : null
    // Of the packets a relay was given, the share it couldn't pass on. Days kept from before it was counted have none.
    const dropped = (r) => r && r.packetsIn > 0 && r.packetsDropped != null ? Math.min(1, r.packetsDropped / r.packetsIn) : null
    const doorSaid = (d, key) => d.missing ? null : sum(Object.values(d.perRelay).map((r) => r[key] || 0))

    const charts = [
      ['c-people', 'l-people', 'line', [
        { name: 'Murmurs', color: COLORS[0], values: days.map((d) => d.murmurs) },
        { name: 'Devices', color: COLORS[1], values: days.map((d) => d.devices) },
      ], num],
      ['c-new', null, 'bar', [{ name: 'New Murmurs', color: COLORS[0], values: days.map((d) => d.missing ? null : d.newMurmurs) }], num],
      ['c-bytes', 'l-bytes', 'bar', names.map((name) => ({ name, color: colorOf(name), values: days.map((d) => d.perRelay[name] ? d.perRelay[name].bytesOut : null) })), bytes],
      ['c-each', null, 'bar', names.length ? [{ name: 'for each at the peak', color: COLORS[0], values: days.map(each) }] : [], bytes,
        (i) => days[i].peakConnected > 0 ? bytes(carriedOn(days[i])) + ' over ' + num(days[i].peakConnected) + ' at once' : 'Not counted that day'],
      ['c-peak', 'l-peak', 'line', names.length ? [
        { name: 'All relays', color: 'var(--ink-2)', values: days.map((d) => d.peakConnected ?? null) },
        ...names.map((name) => ({ name, color: colorOf(name), values: days.map((d) => d.perRelay[name] ? d.perRelay[name].peakConnected : null) })),
      ] : [], num],
      ['c-door', 'l-door', 'bar', names.length ? [
        { name: 'Let in', color: COLORS[2], values: days.map((d) => doorSaid(d, 'admitted')) },
        { name: 'Turned away', color: COLORS[1], values: days.map((d) => doorSaid(d, 'turnedAway')) },
      ] : [], num],
      ['c-drop', 'l-drop', 'line', names.map((name) => ({ name, color: colorOf(name), values: days.map((d) => dropped(d.perRelay[name])) })), pct],
    ]
    for (const [id, legendId, kind, series, fmt, extra] of charts) {
      const el = $(id)
      if (legendId) legend($(legendId), series.length > 1 ? series : [])
      if (!days.length || !series.length || series.every((s) => s.values.every((v) => v == null))) { el.innerHTML = '<div class="empty">Nothing reported yet</div>'; continue }
      el.dataset.label = el.parentElement.querySelector('h2').textContent
      chart(el, days, series, kind, fmt, extra)
    }
  }

  async function load() {
    try {
      const res = await fetch('stats.json', { cache: 'no-store' })
      if (res.ok) { data = await res.json(); render() }
    } catch {}
  }

  for (const button of document.querySelectorAll('.range button')) {
    button.addEventListener('click', () => {
      span = Number(button.dataset.days)
      for (const b of document.querySelectorAll('.range button')) b.setAttribute('aria-pressed', String(b === button))
      render()
    })
  }
  // Drawn again only when it's wider or narrower: a phone's address bar coming and going changes only the height.
  let resizing
  let drawnAt = innerWidth
  addEventListener('resize', () => {
    if (innerWidth === drawnAt) return
    drawnAt = innerWidth
    clearTimeout(resizing)
    resizing = setTimeout(render, 100)
  })
  load()
  setInterval(load, 60000)
})()
</script>
</body>
</html>
`

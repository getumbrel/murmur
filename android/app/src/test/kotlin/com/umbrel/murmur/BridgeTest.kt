// Execute the programs given to the page. The shell build already needs Node.

package com.umbrel.murmur

import kotlin.test.Test
import kotlin.test.assertEquals

class BridgeTest {
  @Test
  fun onlyAnOlderPageNeedsTheUpdateReminder() {
    val script = """
      const assert = require('node:assert/strict')
      const page = new EventTarget()
      const dispatchEvent = e => page.dispatchEvent(e)
      let reminders = 0, calls = 0
      const alert = () => reminders++
      ${Bridge.CALL_AGENT}
      assert.equal(reminders, 1)
      page.addEventListener('murmur:call-agent', e => { e.preventDefault(); calls++ })
      ${Bridge.CALL_AGENT}
      assert.equal(calls, 1)
      assert.equal(reminders, 1)
    """.trimIndent()
    val node = ProcessBuilder("node", "-e", script).redirectErrorStream(true).start()
    val output = node.inputStream.bufferedReader().readText()
    assertEquals(0, node.waitFor(), output)
  }

  @Test
  fun aPageThatKnowsHowGoesToAPlaceItself() {
    val open = Bridge.open("/chat/default/it's?a=1")
    val script = """
      const assert = require('node:assert/strict')
      const page = new EventTarget()
      const dispatchEvent = e => page.dispatchEvent(e)
      const went = []
      assert.equal($open, false)
      page.addEventListener('murmur:open', e => { e.preventDefault(); went.push(e.detail) })
      assert.equal($open, true)
      assert.deepEqual(went, ["/chat/default/it's?a=1"])
    """.trimIndent()
    val node = ProcessBuilder("node", "-e", script).redirectErrorStream(true).start()
    val output = node.inputStream.bufferedReader().readText()
    assertEquals(0, node.waitFor(), output)
  }

  @Test
  fun backIsThePagesOnlyWhileItHasAUseForIt() {
    val script = """
      const assert = require('node:assert/strict')
      const page = new EventTarget()
      const dispatchEvent = e => page.dispatchEvent(e)
      let sheet = true
      page.addEventListener('murmur:back', e => { if (sheet) e.preventDefault(); sheet = false })
      assert.equal(${Bridge.BACK}, true)
      assert.equal(${Bridge.BACK}, false)
    """.trimIndent()
    val node = ProcessBuilder("node", "-e", script).redirectErrorStream(true).start()
    val output = node.inputStream.bufferedReader().readText()
    assertEquals(0, node.waitFor(), output)
  }

  @Test
  fun theCallIsIndependentAndVisibilityOnlyUpdatesTheDevice() {
    val script = """
      const assert = require('node:assert/strict')
      const events = [], messages = [], document = {addEventListener(k, f) { this[k] = f }}
      const post = value => messages.push(value)
      const mic = []
      class Track {
        kind = 'audio'
        readyState = 'live'
        addEventListener(key, f) { this[key] = f }
        stop() { this.readyState = 'ended' }
        clone() { return new Track() }
      }
      class MediaStream {
        track = new Track()
        getAudioTracks() { return [this.track] }
        clone() { return new MediaStream() }
      }
      const window = {murmurBridge: {postMessage(m) { mic.push(JSON.parse(m)) }}}
      const navigator = {mediaDevices:{getUserMedia: async () => new MediaStream()}}
      ;${Bridge.listening(null)}
      ;(async () => {
        const stream = await navigator.mediaDevices.getUserMedia()
        const copy = stream.clone(), track = stream.track.clone()
        stream.track.stop()
        copy.track.ended()
        assert.deepEqual(mic,[{type:'listening',value:true}])
        track.stop()
        assert.deepEqual(mic,[{type:'listening',value:true},{type:'listening',value:false}])
      })().catch(e => { console.error(e); process.exitCode = 1 })
      const localStorage = {getItem(k) { assert.equal(k, 'murmur:notifications-device'); return this.id }}
      const dispatchEvent = e => events.push(e)
      const CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail } }
      const shell = {${Bridge.cards(false, true)}}
      const quiet = {${Bridge.cards(true, false)}}
      assert.equal(shell.call, undefined)
      assert.equal(shell.working, undefined)
      assert.equal(quiet.working, undefined)
      quiet.call(null)
      quiet.callResult({key:'abc', result:'accepted'})
      const app = {${Bridge.cards(true, true)}}
      const data = [{rev:42}]
      localStorage.id = 'one'
      app.working(data)
      data[0].rev = 99
      localStorage.id = 'two'
      document.visibilitychange()
      app.working([])
      document.visibilitychange()
      assert.deepEqual(messages, [
        {type:'call', now:null},
        {type:'callResult', result:{key:'abc',result:'accepted'}},
        {type:'working',now:[{rev:42}],device:'one',cached:false},
        {type:'working',now:[{rev:42}],device:'two',cached:true},
        {type:'working',now:[],device:'two',cached:false},
        {type:'working',now:[],device:'two',cached:true},
      ])
      ${Bridge.pressed("allow", "a'b", 42, "first")}
      ${Bridge.pressed("end", null, 42, "second")}
      assert.equal(events[0].type, 'murmur:call')
      assert.deepEqual(events[0].detail, {action:'allow', key:"a'b", since:42, attempt:"first"})
      assert.deepEqual(events[1].detail, {action:'end',key:undefined,since:42,attempt:"second"})

      // Two eligible entries behind a read-only one. Only the selected
      // entry crosses either bridge, including after withdrawal.
      const first = "GaacFopSvkYJZUPwOkndbtxDH6PlNs3R2Xr8DtqE480"
      const queue = [{words:'Use saved card'}, {key:first, words:'pwd', answers:['once','deny']},
        {key:'A'.repeat(43),words:'date', answers:['once','deny']}]
      const base = {agent:{id:'default',name:'Hermes',hue:278}, hermes:'home', tag:'murmur:chat:same', since:42}
      const ring = {...base, muted:false, state:'thinking'}
      const work = {...base, href:'/chat/default/same',state:'asking'}
      app.call({...ring,ask:queue[0]})
      app.working([{...work,ask:queue[0]}])
      assert.equal(messages.at(-1).now[0].rev,undefined)
      assert.equal(messages.at(-2).now.rev,undefined)
      for (const [rev,ask] of [[45,queue[1]], [46,{key:first,words:'pwd'}],[47,queue[2]]]) {
        app.call({...ring,rev,ask})
        app.working([{...work,rev,ask}])
        assert.deepEqual(messages.at(-2).now.ask, messages.at(-1).now[0].ask)
        assert.equal(messages.at(-2).now.rev,rev)
        if (rev===46) assert.equal(messages.at(-1).now[0].ask.answers,undefined)
        if (rev===45) {
          ${Bridge.pressed("allow", "GaacFopSvkYJZUPwOkndbtxDH6PlNs3R2Xr8DtqE480", 42, "ticket")}
          app.callResult({...events.at(-1).detail,result:'accepted'})
          assert.deepEqual(messages.at(-1),{type:'callResult',result:{
            action:'allow',key:first,since:42,attempt:'ticket',result:'accepted'}})
        }
      }
    """.trimIndent()
    val node = ProcessBuilder("node", "-e", script).redirectErrorStream(true).start()
    val output = node.inputStream.bufferedReader().readText()
    assertEquals(0, node.waitFor(), output)
  }
}

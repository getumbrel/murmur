// The same call can change words many times between two drawings.
// A question, the controls and the last words must still get through.

package com.umbrel.murmur

import kotlin.test.*

class CallWordsTest {
  @Test fun onlyThePrivateLineCanGiveWayToWords() {
    for (question in listOf("Asking first", null))
      for (words in listOf("Tomorrow", null))
        for (step in listOf("Searching the web", null)) {
          assertEquals(question ?: words ?: step ?: "Thinking", callLine("Thinking", question, words, step, true))
          assertEquals("Thinking", callLine("Thinking", question, words, step, false))
        }
  }

  @Test fun yourNewestWordsAndTheStartOfTheAgentsPhrase() {
    val phrase = "We could take the train at nine"
    assertEquals(phrase, Saying(false, phrase).fit { true })
    assertEquals("We could take…", Saying(false, phrase).fit { it.length <= 16 })
    assertEquals("👩🏽‍🚀…", Saying(false, "👩🏽‍🚀abc").fit { it.length <= 8 })
    assertEquals(phrase, Saying(true, phrase).fit { it.length <= phrase.length })
    assertEquals("… train at nine", Saying(true, phrase).fit { it.length <= 16 })
    assertEquals("… الساعة", Saying(true, "كم الساعة").fit { it.length <= 8 })
    assertEquals("…の駅", Saying(true, "明日の駅").fit { it.length <= 3 })
    assertEquals("…á", Saying(true, "longá").fit { it.length <= 3 })
    assertEquals("…👩🏽‍🚀", Saying(true, "abc👩🏽‍🚀").fit { it.length <= 8 })
    assertNull(Saying(true, "abc👩🏽‍🚀").fit { it.length <= 7 })
  }

  @Test fun wordsStayOutOfTheQuestionTheBookTheButtonsAndDiagnostics() {
    val report = """{"agent":{"id":"default","name":"Hermes","hue":278},"state":"thinking","since":1,"rev":2,
      "tag":"${Target.PREFIX}a","hermes":"home","muted":false,"ask":{"words":"pwd","key":"${digest("key")}"},
      "saying":{"by":"agent","text":"private phrase"}}""".json()!!
    val words = assertNotNull(report.saying())
    assertEquals("private phrase", words.fit { true })
    val call = Call.read(report)!!
    val work = call.question()!!
    val card = Card("one", work.target.slot("one"), "mine")
    card.update(work, 2, false, "ticket")
    for (value in listOf(words, call, work, card.json(), card.buttonsFor(work, "screen"))) {
      assertFalse("private phrase" in value.toString())
      assertFalse("saying" in value.toString())
    }
    fun reportWith(n: Int) = """{"saying":{"by":"you","text":"${"👩🏽‍🚀".repeat(n)}"}}""".json()!!
    assertNotNull(reportWith(44).saying())
    assertNull(reportWith(45).saying())
    for (item in listOf("null", "false", "{}", """{"by":"other","text":"Hello"}""",
      """{"by":"you","text":"a\nb"}""", """{"by":"you","text":42}""", """{"by":"you","text":" "}"""))
      assertNull("""{"saying":$item}""".json()!!.saying())
  }

  @Test fun twentyChangesAndOneWakeForTheLastWords() {
    val words = CallWords()
    for (i in 0..19) {
      val delay = words.change(Saying(true, "word $i"), true, i * 50L)
      assertEquals(if (i == 0) 0L else 1000L - i * 50, delay)
      if (delay == 0L) words.shown(i * 50L)
    }
    words.shown(1000)
    assertEquals("word 19", words.latest?.fit { true })
    assertEquals(950L, words.change(Saying(true, "later"), true, 1050))
    assertEquals(0L, words.change(null, true, 1051))
    assertNull(words.latest)
    words.shown(1051)
    assertEquals(0L, words.change(Saying(true, "new"), true, 1052))
    words.shown(1052)
    assertEquals(0L, words.change(Saying(false, "Speaking now"), false, 1053))
    assertEquals(0L, words.change(null, false, 1054))
    assertNull(words.latest)
    words.change(Saying(false, "more"), true, 1055)
    words.clear()
    assertNull(words.latest)
    assertEquals(0L, words.change(Saying(true, "next call"), true, 1056))
  }
}

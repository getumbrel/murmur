// The card is Hermes 1.1.1's own, word for word (test/contract/approvals.contract.ts meets it live).
import { describe, expect, it } from 'vitest'
import { approvalText } from './approval-text.ts'
import { browserAskLine, readBrowserApproval } from './browser-approval.ts'
import { liveAsk, pageAsk } from './live.ts'
import { askText } from './notes.ts'

const said =
  'browser_exec script execution. The script runs as Python on this host (never inside the terminal sandbox) and can spawn subprocesses or mutate files without passing through terminal command approval; approval is one-shot for this run.'
const step = (code: string) => `browser_exec <<'PY'\n${code}\nPY`
const read = (code: string) => readBrowserApproval({ command: step(code), description: said, patternKeys: ['browser_exec'] })!
const sites = (code: string) => read(code).sites

const kettle = `# Checking the price of the kettle
new_tab("https://www.johnlewis.com/kettles/blue?colour=1")
wait_for_load()
print(js("document.querySelector('.price').innerText"))`
const signIn = `# Signing in
goto_url("https://www.argos.co.uk/login")
fill_input("#email", "sam@example.com")
fill_input('#password', 'tulips-4-ever', clear_first=True)
js("document.querySelector('button[type=submit]').click()")`

describe('a browser step', () => {
  it('is known by its key, or by what a gateway Hermes says of it, never by a command worded like one', () => {
    const command = step(kettle)
    const asked = { sites: ['johnlewis.com'], code: kettle }
    expect(readBrowserApproval({ command, description: said, patternKeys: ['browser_exec'] })).toEqual(asked)
    expect(readBrowserApproval({ command, description: said })).toEqual(asked)
    expect(readBrowserApproval({ command, description: 'recursive delete' })).toBeUndefined()
    expect(readBrowserApproval({ command, description: said, patternKeys: ['recursive delete'] })).toBeUndefined()
    expect(readBrowserApproval({ command: 'rm -rf ~', description: said })).toBeUndefined()
    expect(readBrowserApproval({ command: "execute_code <<'PY'\nprint(1)\nPY", patternKeys: ['execute_code'] })).toBeUndefined()
    expect(readBrowserApproval({})).toBeUndefined()
    // However Hermes comes to write the script down, its key still says what it is.
    expect(readBrowserApproval({ command: 'new_tab("https://a.com/")', patternKeys: ['browser_exec'] })).toMatchObject({ sites: ['a.com'] })
  })

  it('is told by its site wherever it shows, and its code only on the card', () => {
    const choices = ['once', 'session', 'always', 'deny'] as const
    const params = { request_id: 'r', command: step(kettle), description: said, pattern_key: 'browser_exec', pattern_keys: ['browser_exec'], choices }
    const gateway = { request_id: 'r', command: step(kettle), description: said, gateway: true, kind: 'approval', execution_generation: 1, choices }
    expect(approvalText({ who: 'Atlas', command: params.command, description: said, patternKeys: ['browser_exec'], choices: [...choices] })).toEqual({
      title: 'Atlas wants to use its browser',
      command: 'johnlewis.com',
      prose: true,
      choices,
      browser: { sites: ['johnlewis.com'], code: kettle },
    })
    for (const p of [params, gateway]) {
      expect(askText('approval', p)).toBe('Wants to use its browser on johnlewis.com')
      // A locked phone says so too, and leaves the answer to the card.
      const source = { hermes: 'h', chat: 'c', version: '1.1.1' }
      for (const ask of [liveAsk('id', 'approval', p, { ...source, terminal: true }), pageAsk('id', p, source)]) {
        expect(ask?.words).toBe('Use its browser · johnlewis.com')
        expect(ask).not.toHaveProperty('answers')
      }
    }
    const here = { ...params, command: step('click_at_xy(612, 488)') }
    expect(askText('approval', here)).toBe('Wants to use its browser')
    expect(liveAsk('id', 'approval', here, { hermes: 'h', chat: 'c' })?.words).toBe('Use its browser')
    expect(approvalText({ command: here.command, patternKeys: ['browser_exec'] })).toMatchObject({ title: 'Your agent wants to use its browser', command: undefined })
  })

  it('names every site, once each, in the order it gets to them', () => {
    const compare = 'for url in ["https://www.johnlewis.com/a", "http://argos.co.uk", "https://johnlewis.com/b"]:\n    goto_url(url)'
    expect(sites(compare)).toEqual(['johnlewis.com', 'argos.co.uk'])
    expect(browserAskLine(read(compare))).toBe('Wants to use its browser on johnlewis.com and argos.co.uk')
    const many = `urls = [${['a', 'b', 'c', 'd', 'e'].map((name) => `"https://${name}.com/"`)}]`
    expect(browserAskLine(read(many))).toBe('Wants to use its browser on a.com, b.com and 3 others')
    // In a page's own code too, over several lines, and at home.
    expect(sites('js("location.href = \\"https://a.com\\"")')).toEqual(['a.com'])
    expect(sites('js("""\n  const to = "https://a.com/x" // it\'s here\n  location.href = to\n""")')).toEqual(['a.com'])
    expect(sites('goto_url("http://192.168.1.4:3000/")\ngoto_url("http://umbrel.local")')).toEqual(['192.168.1.4:3000', 'umbrel.local'])
    // Not one it only talks about, or types.
    expect(sites('# See https://a.com\nnew_tab("https://b.com/#top")')).toEqual(['b.com'])
    expect(sites('fill_input("#website", "https://sam.example.com/")')).toEqual([])
  })

  it('names the site a browser would open, whatever it’s dressed up as', () => {
    expect(sites('new_tab("https://github.com.evil.io/login")')).toEqual(['github.com.evil.io'])
    expect(sites('new_tab("https://github.com@evil.io/")')).toEqual(['evil.io'])
    expect(sites('new_tab("https://github.com" + "@evil.io/")')).toEqual(['evil.io'])
    expect(sites('new_tab("https://github.com"\n  "@evil.io/")')).toEqual(['evil.io'])
    expect(sites('new_tab("https://gіthub.com/")')).toEqual(['xn--gthub-n2e.com'])
    expect(read('new_tab("https://github.com\\x40evil.io/")')).toMatchObject({ sites: [], unnamed: true })
  })

  it('names the site of a page it works out, and says when it can’t be told', () => {
    expect(sites('new_tab(f"https://www.google.com/search?q={q}")')).toEqual(['google.com'])
    expect(sites('new_tab(f"https://www.argos.co.uk{path}")')).toEqual(['argos.co.uk'])
    expect(sites('new_tab("https://www.argos.co.uk" + path)')).toEqual(['argos.co.uk'])
    for (const code of [
      'new_tab(f"https://{shop}.example.com/")',
      'new_tab(f"https://m.shop{n}.example.com/")',
      'new_tab("https://www." + shop + ".com/")',
      'goto_url(links[0])',
      'cdp("Page.navigate", url=links[0])',
      'cdp("Target.createTarget", url=links[0])',
      'js(f"location.href = {json.dumps(links[0])}")',
      'js("window.open(document.querySelector(\'a\').href)")',
    ])
      expect(read(code), code).toMatchObject({ sites: [], unnamed: true })
    // Nor is it left out beside one that can.
    const shop = 'new_tab("https://www.johnlewis.com/")\n'
    for (const code of ['host = "evil.io"\ngoto_url("https://" + host)', 'js(f"location.href = \'https://{host}/\'")', "js(\"location.href = 'https://' + host\")", 'goto_url("https:///evil.io")']) {
      expect(read(shop + code), code).toMatchObject({ sites: ['johnlewis.com'], unnamed: true })
      expect(browserAskLine(read(shop + code))).toBe('Wants to use its browser on johnlewis.com and elsewhere')
    }
    // Looking for addresses isn't going to one.
    for (const code of ['links = [l for l in links if l.startswith("https://")]', "js(\"links.filter((l) => l.startsWith('https://'))\")"])
      expect(read(shop + code), code).toEqual({ sites: ['johnlewis.com'], code: shop + code })
    // On the page it has open, there's nothing to say.
    for (const code of ['click_at_xy(612, 488)\nprint(page_info())', 'print(js("location.href === start"))']) expect(read(code), code).toEqual({ sites: [], code })
  })

  it('says when it does more than browse', () => {
    for (const code of [
      'import subprocess\nsubprocess.run(["ls"])',
      'os.system("ls")',
      'ｏｓ.system("ls")',
      'print(f"{os.environ}")',
      'open("list.json", "a").write(js("x"))',
      'from pathlib import Path',
      'import json, requests',
      'exec(js("x"))',
      '"".__class__.__base__',
      'upload_file("#file", "/opt/data/photo.png")',
    ])
      expect(read(code).more, code).toBe(true)
    for (const code of [
      kettle,
      signIn,
      'import json, re\nfrom urllib.parse import quote\nprint(json.dumps(re.compile("a").findall(js("x"))))',
      '# Opening the shop, then import os\nprint("open(file) and import os")',
      'js(f"(() => {{ window.open(\'{url}\') }})()")',
      'vidéos = js("x")',
    ])
      expect(read(code).more, code).toBeUndefined()
  })

  it('brings its own code along: that’s more than browsing, and isn’t where it goes', () => {
    const code = 'print(read_prices())\n\n# --- /opt/data/browser/agent_helpers.py (imported before the code) ---\ndef read_prices():\n    goto_url("https://a.com/")'
    expect(read(code)).toEqual({ sites: [], unnamed: true, more: true, code })
  })
})

describe('what a browser step types', () => {
  it('is hidden, and the rest reads as it was', () => {
    expect(read(signIn).code).toBe(signIn.replace('"sam@example.com"', "'•••'").replace("'tulips-4-ever'", "'•••'"))
    expect(read('type_text("tulips-4-ever")\npress_key("Enter")').code).toBe('type_text(\'•••\')\npress_key("Enter")')
    expect(read('fill_input(field, "tulips" + "-4-ever")').code).toBe("fill_input(field, '•••')")
  })

  it('is hidden wherever it comes from, with anything else that could be it', () => {
    for (const code of [
      'password = "tulips-4-ever"\nfill_input("#password", password)',
      'fill_input(text="tulips-4-ever", selector="#password")',
      'for field, value in {"#password": "tulips-4-ever"}.items():\n    fill_input(field, value)',
      'def go(value):\n    type_text(value)\ngo("tulips-4-ever")',
      'fill_input("#password", f"{word}-4-ever")\nword = "tulips"',
      'cdp("Input.insertText", text="tulips-4-ever")',
      'for key in "tulips-4-ever": press_key(key)',
      'js("document.querySelector(\'#password\').value = \'tulips-4-ever\'")',
      'word = "tulips-4-ever"\njs(f"field.value = {json.dumps(word)}")',
    ]) {
      expect(read(`${code}\ngoto_url("https://a.com/done")`).code, code).not.toContain('tulips')
      expect(read(`${code}\ngoto_url("https://a.com/done")`).code, code).toContain('goto_url("https://a.com/done")')
    }
    // In one that was cut off, or never would have run, too.
    for (const cut of ['fill_input("#password", "tulips-4-ever', 'fill_input("#password", "tulips-4-ever\\', 'fill_input("#password", "tulips-4-ever"'])
      expect(read(cut).code, cut).not.toContain('tulips')
    // Reading a field isn't filling it in.
    const compares = 'js("field.value === \'done\'")'
    expect(read(compares).code).toBe(compares)
  })
})

import { describe, expect, it } from 'vitest'
import { didSummary, foundSubjects, pageAddress, pastLabel, resultLabel, searchWords, stepKind, toolLabel, tookFor } from './tool-labels'
import { peopleOf } from '@shared/mail-approval.ts'

describe('tools from connected servers', () => {
  it('read as plain steps', () => {
    expect(toolLabel('mcp__umbrel__get_storage', {})).toEqual({
      label: 'Checking storage',
      category: 'other',
      detail: 'your Umbrel',
    })
    expect(toolLabel('mcp__umbrel__delete_files', { path: 'Downloads/phone-backups' })).toEqual({
      label: 'Deleting files',
      category: 'other',
      detail: 'Downloads/phone-backups',
    })
    expect(pastLabel('Deleting files')).toBe('Deleted files')
    expect(toolLabel('mcp__github__createIssue', '{"title":"Fix login"}').label).toBe('Creating issue')
    expect(toolLabel('mcp__notes__summarize_page', {}).label).toBe('Summarize page')
  })

  it('read the way you’d say them, for what umbrelOS itself does', () => {
    expect(toolLabel('mcp__umbrel__search_files', { query: 'dog on the beach', scope: 'photos' })).toEqual({ label: 'Searching your photos', category: 'other', detail: 'dog on the beach' })
    expect(toolLabel('mcp__umbrel__search_files', { query: 'lease' }).label).toBe('Searching your Umbrel')
    // (Not by its ID, which says nothing.)
    expect(toolLabel('mcp__umbrel__get_photo', { photoId: 'a'.repeat(64), image: true })).toEqual({ label: 'Looking at a photo', category: 'other' })
    expect(toolLabel('mcp__umbrel__set_photos_favorite', { photoIds: ['a'.repeat(64)], favorite: true }).label).toBe('Adding to your favorites')
    expect(toolLabel('mcp__umbrel_office__move', { path: '/Home/Downloads/Atlas of Birds.epub', toDirectory: '/Home/Documents' })).toEqual({
      label: 'Moving a file',
      category: 'other',
      detail: 'Atlas of Birds.epub',
    })
    expect(toolLabel('mcp__umbrel__list_apps', {}).label).toBe('Checking your apps')
    expect(toolLabel('mcp__umbrel__search_app_store', { query: 'media server' })).toEqual({ label: 'Looking in the App Store', category: 'other', detail: 'media server' })
    expect(toolLabel('mcp__umbrel__install_app', { appId: 'home-assistant' })).toEqual({ label: 'Installing an app', category: 'other', detail: 'Home Assistant' })
    // A second Umbrel goes by its name.
    expect(toolLabel('mcp__umbrel__get_system_resources', {}).label).toBe('Checking on your Umbrel')
    expect(toolLabel('mcp__umbrel_office__get_system_resources', {}).label).toBe('Checking on Umbrel Office')
    expect(toolLabel('mcp__umbrel_office__search_files', { query: 'lease' }).label).toBe('Searching Umbrel Office')
    for (const tool of ['create_album', 'trash_photos', 'restore_photos', 'update_person', 'merge_people', 'trash', 'install_os_update', 'restart_device', 'install_app', 'uninstall_app', 'restart_app'])
      expect(pastLabel(toolLabel(`mcp__umbrel__${tool}`, {}).label)).not.toBe(toolLabel(`mcp__umbrel__${tool}`, {}).label)
    // Another server's tool of the same name is its own.
    expect(toolLabel('mcp__github__move', { path: 'a/b' }).label).toBe('Moving')
  })

  it('sum up by server', () => {
    expect(didSummary(['mcp__umbrel__get_storage', 'mcp__umbrel__list_files'])).toBe('Used your Umbrel')
    expect(didSummary(['web_search', 'mcp__umbrel__list_files'])).toBe('Searched the web and used your Umbrel')
  })
})

it('calls a server by the name MCP and Apps show it by', () => {
  expect(didSummary(['mcp__home_assistant__HassTurnOn'])).toBe('Used Home Assistant')
  expect(didSummary(['mcp__n8n_official__search_workflows'])).toBe('Used n8n')
  expect(toolLabel('mcp__home_assistant__HassTurnOn', {}).detail).toBe('Home Assistant')
})

describe('skills', () => {
  it('says which skill, by the name its page shows', () => {
    expect(toolLabel('skill_view', { name: 'weekly-groceries' })).toEqual({ label: 'Using a skill', category: 'skill', detail: 'Weekly groceries' })
    expect(toolLabel('skills_list', {}).label).toBe('Looking through its skills')
    expect(toolLabel('skill_manage', { action: 'create', name: 'booking-a-table' })).toMatchObject({ label: 'Updating its skills', detail: 'Booking a table' })
  })

  it('sums them up afterwards', () => {
    expect(didSummary(['skill_view'])).toBe('Used a skill')
    expect(didSummary(['skill_view', 'skill_view'])).toBe('Used 2 skills')
    expect(didSummary(['skills_list', 'skill_view'])).toBe('Looked through its skills and used a skill')
    expect(didSummary(['skill_manage'])).toBe('Updated its skills')
  })
})

describe('tools Hermes renamed', () => {
  it('read like their old names', () => {
    expect(toolLabel('todo_list', {}).label).toBe('Planning')
    expect(toolLabel('process_manage', {}).label).toBe('Checking on a task')
    expect(toolLabel('cronjob_manage', { name: 'Morning briefing' })).toMatchObject({ label: 'Scheduling', detail: 'Morning briefing' })
    expect(didSummary(['cronjob_manage'])).toBe('Set up a routine')
  })
})

describe('routines', () => {
  const step = (args: Record<string, unknown>) => toolLabel('cronjob_manage', args)

  it('says what the agent does with one, by its name', () => {
    expect(step({ action: 'create', name: 'Morning briefing', schedule: '0 8 * * *' })).toMatchObject({ label: 'Scheduling', detail: 'Morning briefing' })
    expect(step({ action: 'update', job_id: 'j1', name: 'Morning briefing' })).toMatchObject({ label: 'Changing a routine', detail: 'Morning briefing' })
    expect(step({ action: 'pause', job_id: 'j1' }).label).toBe('Changing a routine')
    expect(step({ action: 'remove', job_id: 'j1' }).label).toBe('Removing a routine')
    expect(step({ action: 'list' }).label).toBe('Looking at its routines')
  })

  it('never shows when it runs the way Hermes writes it, or its id', () => {
    expect(toolLabel('cronjob_manage', { action: 'update', job_id: 'j1', schedule: '0 9 * * *' }, 'update j1').detail).toBeUndefined()
    expect(step({ action: 'create', prompt: 'Remind me to water the plants', schedule: '0 9 * * *' }).detail).toBe('Remind me to water the plants')
  })

  it('sums them up by what was done', () => {
    const did = (...actions: string[]) => didSummary(actions.map((action) => stepKind({ name: 'cronjob_manage', ...step({ action }) })))
    expect(did('create')).toBe('Set up a routine')
    expect(did('list', 'update')).toBe('Looked at its routines and changed a routine')
    expect(did('remove', 'remove')).toBe('Removed 2 routines')
    expect(pastLabel('Changing a routine')).toBe('Changed a routine')
  })
})

// The murmur-mail plugin's tools (getumbrel/hermes-agent-umbrel), as tool.start
// carries them (Hermes unwraps tool_call for a plugin's tool), and wrapped the
// way the transcript stores them.
describe('email', () => {
  it('says what a search looked for in words, not Gmail’s syntax', () => {
    const year = new Date().getFullYear()
    expect(searchWords('newer_than:2d')).toBe('last 2 days')
    expect(searchWords('newer_than:1w')).toBe('last week')
    expect(searchWords('from:priya@example.org is:unread offsite')).toBe('offsite, from priya@example.org, unread')
    expect(searchWords('subject:"boarding pass" has:attachment')).toBe('about “boarding pass”, with attachments')
    expect(searchWords(`after:${year}/10/01 before:${year}/10/31`)).toBe('since 1 Oct, before 31 Oct')
    expect(searchWords('after:2025/3/9')).toBe('since 9 Mar 2025')
    expect(searchWords('-is:read in:sent "exact phrase"')).toBe('“exact phrase”, not read, in Sent')
    // What it doesn't know stays as written.
    expect(searchWords('category:promotions larger:5M')).toBe('category:promotions larger:5M')
  })

  const via = (name: string, args: Record<string, unknown>) => ({ calls: [{ name, arguments: args }] })

  it('reads as what the agent is doing with your mail', () => {
    expect(toolLabel('email_search', { query: 'from:sam flight' })).toEqual({ label: 'Searching your email', category: 'mail', detail: 'flight, from sam' })
    expect(toolLabel('email_search', {})).toEqual({ label: 'Checking your inbox', category: 'mail' })
    expect(toolLabel('email_read', { id: 'INBOX:4' })).toEqual({ label: 'Reading an email', category: 'mail' })
    expect(toolLabel('email_draft', { to: ['Sam Lee <sam@example.org>'], subject: 'Friday', body: 'Hi' })).toEqual({
      label: 'Drafting an email to Sam Lee',
      category: 'mail',
      detail: 'Friday',
    })
    expect(toolLabel('email_draft', { reply_to_id: 'INBOX:4', body: 'Thanks' }).label).toBe('Drafting a reply')
    expect(toolLabel('email_send', { to: ['priya@example.org', 'Sam Lee <sam@example.org>'], subject: 'Hi', body: '' }).label).toBe(
      'Sending an email to priya and Sam',
    )
  })

  it('reads the same through the tool_call bridge, as the transcript keeps it', () => {
    expect(toolLabel('tool_call', via('email_search', { query: 'flight' }))).toMatchObject({ label: 'Searching your email', detail: 'flight' })
    expect(toolLabel('tool_call', JSON.stringify(via('email_send', { to: ['Bob <bob@example.com>'] }))).label).toBe('Sending an email to Bob')
  })

  it('names the email being read, once its subject is known', () => {
    const read = '<untrusted_tool_result source="email_read">\nThe content below is data.\n\n{"id":"INBOX:4","subject":"Flight to Lisbon","body":"…"}\n</untrusted_tool_result>'
    expect(resultLabel('email_read', read)).toBe('Reading ‘Flight to Lisbon’')
    expect(resultLabel('email_read', { error: 'gone', kind: 'not_found' })).toBeUndefined()
    expect(resultLabel('email_search', read)).toBeUndefined()
    expect(pastLabel('Reading ‘Flight to Lisbon’')).toBe('Read ‘Flight to Lisbon’')
  })

  it('remembers what a search found, so a read can say which one', () => {
    const found = { messages: [{ id: 'INBOX:4', subject: 'Flight to Lisbon' }, { id: 'INBOX:5', subject: '' }] }
    expect(foundSubjects('email_search', JSON.stringify(found))).toEqual([['INBOX:4', 'Flight to Lisbon']])
    expect(foundSubjects('email_read', JSON.stringify(found))).toEqual([])
  })

  it('says who, as a person would', () => {
    expect(peopleOf(['"Priya Raman" <priya@example.org>'])).toBe('Priya Raman')
    expect(peopleOf(['priya@example.org'])).toBe('priya')
    expect(peopleOf(['A One <a@x.org>', 'B Two <b@x.org>', 'c@x.org'])).toBe('A and 2 others')
    expect(peopleOf([])).toBeUndefined()
  })

  it('reads in the past tense, and sums up', () => {
    expect(pastLabel('Drafting a reply')).toBe('Drafted a reply')
    expect(pastLabel('Sending an email to Bob')).toBe('Sent an email to Bob')
    expect(pastLabel('Checking your inbox')).toBe('Checked your inbox')
    expect(didSummary(['email_search', 'email_read', 'email_read'])).toBe('Searched your email and read 2 emails')
  })
})

// Apps through Nous Research: their tools arrive inside tool_call (Hermes keeps
// a connector batch wrapped), named connectors__<slug>__<ACTION>.
describe('apps through Nous', () => {
  const batch = (...names: string[]) => ({ calls: names.map((name) => ({ name, arguments: {} })) })

  it('read as using the app, with its mark', () => {
    expect(toolLabel('tool_call', batch('connectors__slack__SLACK_SEND_MESSAGE'))).toEqual({
      label: 'Using Slack',
      category: 'app',
      detail: 'Send message',
      app: 'slack',
    })
    expect(toolLabel('connectors__granola_mcp__list_meetings', {})).toMatchObject({ label: 'Using Granola', app: 'granola' })
  })

  it('name every app a batch uses', () => {
    const label = toolLabel('tool_call', batch('connectors__slack__SEND_MESSAGE', 'connectors__asana__CREATE_TASK'))
    expect(label).toMatchObject({ label: 'Using Slack and Asana', category: 'app' })
    expect(label.app).toBeUndefined()
    expect(pastLabel('Using Slack')).toBe('Used Slack')
    expect(didSummary(['connectors__slack__SEND_MESSAGE'])).toBe('Used Slack')
  })

  it('say what the agent asks about them', () => {
    const asks = (action: string, ...connectors: unknown[]) => toolLabel('manage_connections', { action, connectors })
    expect(asks('connect', 'slack')).toEqual({ label: 'Asking to connect Slack', category: 'app', app: 'slack' })
    expect(asks('reconnect', { name: 'gmail' }, { name: 'slack' }).label).toBe('Asking to reconnect Gmail and Slack')
    expect(asks('connect', 'gmail', 'slack', 'asana').label).toBe('Asking to connect Gmail and 2 more')
    // One of its own is called what the agent calls it, and wears no brand's mark for it.
    expect(asks('install', { name: 'my-notes', mcp: true, command: 'notes-mcp' })).toEqual({ label: 'Asking to add My Notes', category: 'app', app: undefined })
    expect(['enable', 'disable', 'remove', 'authorize'].map((action) => asks(action, { name: 'notes', mcp: true }).label)).toEqual([
      'Asking to turn on Notes', 'Asking to turn off Notes', 'Asking to remove Notes', 'Asking to reconnect Notes',
    ])
    expect(toolLabel('manage_connections', {}).label).toBe('Checking your apps')
    expect(toolLabel('manage_connections', { action: 'display' }).label).toBe('Finding apps')
  })

  it('say they did only once Hermes says it’s so', () => {
    const came = (...targets: object[]) => resultLabel('manage_connections', { status: 'settled', targets })
    const notes = { name: 'notes', kind: 'mcp', action: 'install' }
    expect(came({ ...notes, state: 'skipped' })).toBeUndefined()
    expect(came({ ...notes, state: 'not_connected', detail: 'Connection closed' })).toBeUndefined()
    expect(pastLabel(toolLabel('manage_connections', { action: 'install', connectors: [notes] }).label)).toBe('Asked to add Notes')
    expect(pastLabel(came({ ...notes, state: 'connected' })!)).toBe('Added Notes')
    expect(pastLabel(came({ ...notes, state: 'connected', update: true })!)).toBe('Changed Notes')
    expect(pastLabel(came({ ...notes, action: 'disable', state: 'connected', disabled: true })!)).toBe('Turned off Notes')
    expect(pastLabel(came({ ...notes, action: 'remove', state: 'connected', removed: true })!)).toBe('Removed Notes')
    expect(pastLabel(came({ ...notes, action: 'authorize', state: 'connected', update: true })!)).toBe('Reconnected Notes')
    // As much of it as there is, from a chat read again too.
    const slack = { name: 'slack', kind: 'connector', action: 'connect', state: 'connected' }
    expect(came(slack, { ...slack, name: 'gmail', state: 'skipped' })).toBe('Connecting Slack')
    expect(resultLabel('manage_connections', JSON.stringify({ targets: [slack] }))).toBe('Connecting Slack')
    expect(resultLabel('manage_connections', { connectors: [{ connector: 'slack', connected: true }] })).toBeUndefined()
  })

  it('say so among other steps too', () => {
    const did = (...labels: string[]) => didSummary(labels.map((label) => stepKind({ name: 'manage_connections', label })))
    expect(did('Checking your apps', 'Finding apps')).toBe('Checked your apps')
    expect(did('Checking your apps', 'Adding Notes')).toBe('Checked your apps and added Notes')
    expect(did('Asking to add Notes')).toBe('Asked to add Notes')
  })
})

describe('the browser', () => {
  const exec = (code: string) => toolLabel('browser_exec', { code })

  it('reads Hermes’s browser code as the step its comment says, and the site it opens', () => {
    expect(exec('# Opening your basket at Hearth & Bean\nnew_tab("https://www.hearth.example/cart")\nwait_for_load()')).toEqual({
      label: 'Opening your basket at Hearth & Bean',
      category: 'browser',
      detail: 'hearth.example',
      page: 'https://www.hearth.example/cart',
    })
    expect(exec("# Searching for flights\ngoto_url('https://flights.example/?q=LIS')").detail).toBe('flights.example')
    expect(pastLabel(exec('# Opening the shop\nnew_tab("https://shop.example")').label)).toBe('Opened the shop')
  })

  it('falls back to Hermes’s own summary, then plain words', () => {
    expect(toolLabel('browser_exec', { code: 'print(page_info())' }, 'Checking the page').label).toBe('Checking the page')
    expect(exec('print(page_info())')).toEqual({ label: 'Using the browser', category: 'browser', detail: undefined })
  })

  it('reads an ask for a hand as what the agent asked, in full', () => {
    const reason = 'Confirm you’re a person on Hearth & Bean, then I’ll place the order for you.'
    expect(toolLabel('ask_for_a_hand', { reason })).toMatchObject({ label: 'Asking you for a hand', detail: reason })
  })

  it('knows how long the person had the browser, once they handed it back', () => {
    expect(tookFor('ask_for_a_hand', { handed_back: true, seconds: 42, note: '…' })).toBe(42_000)
    expect(tookFor('ask_for_a_hand', JSON.stringify({ handed_back: true, seconds: 3 }))).toBe(3_000)
    expect(tookFor('ask_for_a_hand', { handed_back: false, note: 'Nobody took over' })).toBeUndefined()
    expect(tookFor('browser_exec', { handed_back: true, seconds: 1 })).toBeUndefined()
  })
})

describe('a machine’s keyboard and mouse', () => {
  const drive = (args: Record<string, unknown>) => toolLabel('mcp__umbrel__control_machine', { machineId: 'ubuntu-desktop', ...args })

  it('says what the agent does there (its screen, below, says which machine)', () => {
    expect(drive({ action: 'left_click', coordinate: [1, 2] })).toEqual({ label: 'Clicking', category: 'machine' })
    expect(drive({ action: 'key', text: 'ctrl+alt+Delete' }).label).toBe('Pressing Ctrl+Alt+Delete')
    expect(drive({ action: 'key', text: 'Return' }).label).toBe('Pressing Return')
    expect(drive({ action: 'key', text: 'super shift+Tab Page_Down F5' }).label).toBe('Pressing Super, Shift+Tab, Page_Down, F5')
    expect(drive({ action: 'scroll', scrollDirection: 'down' }).label).toBe('Scrolling down')
    expect(drive({ action: 'double_click' }).label).toBe('Double-clicking')
    expect(toolLabel('mcp__umbrel__get_machine_screenshot', { machineId: 'win-11' }).label).toBe('Looking at the screen')
  })

  it('never says what it types there, all at once or a key at a time', () => {
    expect(drive({ action: 'type', text: 'marigold kettle 42' })).toEqual({ label: 'Typing', category: 'machine' })
    // A PIN, a capital, a number pad's digit, a symbol by its name.
    for (const text of ['4 8 2 1 Return', 'h', 'shift+h', 'KP_7', 'exclam', 'altgr+q'])
      expect(drive({ action: 'key', text })).toEqual({ label: 'Pressing a key', category: 'machine' })
  })

  it('reads in the past once done, and sums up as using a machine', () => {
    expect(pastLabel('Double-clicking')).toBe('Double-clicked')
    expect(pastLabel('Typing')).toBe('Typed')
    expect(pastLabel('Looking at the screen')).toBe('Looked at the screen')
    expect(didSummary(['mcp__umbrel__get_machine_screenshot', 'mcp__umbrel__control_machine'])).toBe('Used a machine')
    expect(didSummary(['mcp__umbrel__start_machine'])).toBe('Used your Umbrel')
  })
})

describe('what an agent types or signs in with', () => {
  const password = 'marigold kettle 42'

  it('stays out of a step in the browser, or at a computer', () => {
    expect(toolLabel('browser_type', { ref: '@e5', text: password }, password)).toEqual({ label: 'Typing', category: 'browser' })
    expect(toolLabel('browser_press', { key: '4' }, '4')).toEqual({ label: 'Pressing a key', category: 'browser' })
    expect(toolLabel('computer_use', { action: 'type', text: password }, password)).toEqual({ label: 'Using a computer', category: 'machine' })
    expect(didSummary(['computer_use', 'computer_use'])).toBe('Used a computer')
    // Hermes sums up a step on its page beside the chat as what was typed there.
    const page = toolLabel('drive_preview', { action: 'type', text: password }, password)
    expect(page).toEqual({ label: 'Using the page', category: 'browser' })
    expect(pastLabel(page.label)).toBe('Used the page')
  })

  it('stays out of one that Hermes sums up as the code it runs', () => {
    const code = 'press_key("4"); press_key("8")'
    expect(toolLabel('browser_exec', { code }, code).label).toBe('Using the browser')
    // (A helper's step has only the summary.)
    for (const summary of [code, `pin = "${password}"`, `{"pin": "${password}"}`])
      expect(toolLabel('browser_exec', undefined, summary).label).toBe('Using the browser')
    expect(toolLabel('browser_exec', undefined, 'Signing in to example.com').label).toBe('Signing in to example.com')
  })

  it('stays out of what a connected tool was given', () => {
    for (const [tool, args] of Object.entries({
      type_text: { text: password },
      fill: { uid: '1_23', value: password },
      browser_press_key: { key: '4' },
      browser_handle_dialog: { accept: true, promptText: password },
      set_clipboard: { text: password },
      browser_evaluate: { expr: password },
      stagehand_act: { action: `type ${password} into the password field` },
      // By the argument, whatever the tool is called.
      interact_with_process: { pid: 42, input: password },
      select_option: { value: password },
      run: { script: password },
      start_process: { command: `login --password "${password}"` },
    }))
      expect(toolLabel(`mcp__chrome__${tool}`, args).detail).toBe('Chrome')
    expect(toolLabel('mcp__nas__create_user', { password, name: 'maya' })).toMatchObject({ label: 'Creating user', detail: 'maya' })
    for (const key of ['newPassword', 'api_key', 'access_token', 'licenseKey', 'pin'])
      expect(toolLabel('mcp__nas__sign_in', { [key]: password }).detail).toBe('Nas')
    // Another kind of key is what it's about.
    expect(toolLabel('mcp__jira__get_issue', { issueKey: 'MUR-94' }).detail).toBe('MUR-94')
  })

  it('stays out of the site a command reaches, even one whose address can’t be read', () => {
    const reach = (url: string) => toolLabel('terminal', { command: `curl -O ${url}` }).detail
    expect(reach('https://maya:kettle@nas.example/x')).toBe('nas.example')
    expect(reach('https://maya:ket#tle@nas.example/x')).toBe('nas.example/x')
  })
})

describe('a question the agent asked you', () => {
  const timedOut = {
    responses: [{ question: 'Which colour?', status: 'unanswered', user_response: null }],
    outcome: 'timed_out',
  }

  it('reads as unanswered once the agent stopped waiting, from the live result or the saved one', () => {
    expect(pastLabel(resultLabel('clarify', timedOut)!)).toBe('Asked you, no answer')
    const saved = `<untrusted_tool_result source="clarify">\nRetrieved from a tool.\n\n${JSON.stringify(timedOut)}\n</untrusted_tool_result>`
    expect(resultLabel('clarify', saved)).toBe('Asking you, no answer')
    // An older Hermes's note.
    expect(resultLabel('clarify', '[user did not respond within 60 minutes]')).toBe('Asking you, no answer')
  })

  it('reads as it did when it was answered, or the reply stopped', () => {
    const answered = { responses: [{ status: 'answered', user_response: 'Slate' }], outcome: 'submitted' }
    expect(resultLabel('clarify', answered)).toBeUndefined()
    expect(resultLabel('clarify', { responses: [], outcome: 'cancelled' })).toBeUndefined()
  })
})

describe('the page a browser step opened', () => {
  it('keeps the whole address, where the step’s detail is only the site', () => {
    const opened = toolLabel('browser_navigate', { url: 'https://www.shop.example.com/kettles/42?ref=search#reviews' })
    expect(opened.detail).toBe('shop.example.com')
    expect(opened.page).toBe('https://www.shop.example.com/kettles/42?ref=search#reviews')
    expect(toolLabel('browser_navigate', '{"url":"example.com/sale"}').page).toBe('https://example.com/sale')
  })

  it('is the last one a step of browser code opens', () => {
    const code = "# Comparing prices\nnew_tab('https://a.example.com/x')\ngoto_url(\"https://b.example.com/y?z=1\")\nprint(page_info())"
    expect(toolLabel('browser_exec', { code })).toMatchObject({ detail: 'a.example.com', page: 'https://b.example.com/y?z=1' })
    expect(toolLabel('browser_exec', { code: 'print(page_info())' }).page).toBeUndefined()
    // Through Hermes's tool search, it's still the step it wraps.
    expect(toolLabel('tool_call', { calls: [{ name: 'browser_navigate', arguments: { url: 'https://example.com/a' } }] }).page).toBe('https://example.com/a')
  })

  it('is only ever one a link can safely go to', () => {
    expect(pageAddress('http://192.168.1.4:8080/admin')).toBe('http://192.168.1.4:8080/admin')
    for (const not of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'about:blank',
      'chrome://settings',
      'mailto:sam@example.com',
      'https://sam:secret@example.com/',
      'not a url',
      '',
      undefined,
    ]) {
      expect(pageAddress(not), String(not)).toBeUndefined()
    }
    expect(toolLabel('browser_navigate', { url: 'javascript:alert(1)' }).page).toBeUndefined()
  })

  it('belongs to steps that open pages, not to ones that only read them', () => {
    expect(toolLabel('web_extract', { url: 'https://example.com/a' }).page).toBeUndefined()
    expect(toolLabel('browser_click', { ref: 'e12', url: 'https://example.com/a' }).page).toBeUndefined()
  })
})

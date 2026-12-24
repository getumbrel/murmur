import { beforeEach, describe, expect, it, vi } from 'vitest'

type Shown = [title: string, options: { id: string; description?: string; duration?: number; closeButton?: boolean; onDismiss?: () => void }]
const toast = Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn(), dismiss: vi.fn() })
vi.mock('sonner', () => ({ toast }))
vi.mock('@/hermes/gateway', () => ({ gateway: { onEvent: () => {} } }))
vi.mock('./low-space', () => ({ LOW_SPACE: 'sessions.auto_prune', showLowSpace: () => {} }))

const { readStartupNotice } = await import('./startup-notices')
const { showNotice } = await import('./notices')

// As Hermes 1.0.8 writes them (hermes_cli/plugins_cadence.py, memory_provider_migration.py, agent/agent_init_*.py).
const UPDATED = '✓ Plugins updated automatically: hindsight (3f1c9a20 → b7e04d11). Turn this off with `hermes plugins auto-update off`.'
const REVIEW =
  "Plugin update for web-clipper needs your review; nothing was changed. Run `hermes plugins update web-clipper` in a terminal. (Updating 'web-clipper' to c41f9a7b adds tools: clip_page, clip_selection; hooks: on_session_start. Confirm to continue.)"
const NEWER =
  'Plugin update for home-lights needs a newer Hermes; nothing was changed. Run `hermes update`, and it applies on the next check. (home-lights 2.4.0 requires Hermes >=1.1.0; this is Hermes 1.0.8)'
const FAILED =
  "Plugin update for calendar-sync could not be applied automatically. Run `hermes plugins update calendar-sync` in a terminal to see why. (PluginOperationError: Plugin 'calendar-sync' has local changes in its folder.)"
const MEMORY =
  "⚠ Memory provider 'mem0' is installed but failed to load, so external memory is off for this session (built-in memory still works). The log names the error; `hermes memory status` shows the plugin's state."

let keys = 0
/** The way it arrives: a sticky notice under a key of its own. */
const say = (text: string) =>
  showNotice({ text, level: text.startsWith('✓') ? 'success' : 'warn', kind: 'sticky', ttl_ms: null, key: `startup-warning.${(keys++).toString(16).padStart(8, '0')}` })
const last = (level: 'info' | 'success' | 'warning') => toast[level].mock.lastCall as Shown

describe('what Hermes did or found on its own', () => {
  beforeEach(() => {
    // Whatever the test before left up is put away.
    ;(toast.info.mock.lastCall as Shown | undefined)?.[1].onDismiss?.()
    vi.clearAllMocks()
  })

  it('is read out of its words for a terminal', () => {
    expect(readStartupNotice(UPDATED)).toEqual({ updated: ['hindsight'] })
    expect(readStartupNotice('✓ Plugins updated automatically: hindsight (1.2.0 → 1.3.0), mem0, web-clipper (3f1c9a20 → b7e04d11). Turn this off with `hermes plugins auto-update off`.')).toEqual({
      updated: ['hindsight', 'mem0', 'web-clipper'],
    })
    expect(readStartupNotice(REVIEW)).toEqual({ left: 'web-clipper', line: 'web-clipper needs your OK in Hermes' })
    expect(readStartupNotice(NEWER)).toEqual({ left: 'home-lights', line: 'home-lights needs a newer Hermes' })
    expect(readStartupNotice(FAILED)).toEqual({ left: 'calendar-sync', line: 'calendar-sync' })
    expect(readStartupNotice(MEMORY)).toEqual({ title: 'mem0 isn’t working', description: 'Your agent still has its own memory' })
    expect(
      readStartupNotice("⚠ Plugin 'web-clipper' is enabled but failed to load: its Python dependencies are missing from the environment Hermes runs in (lxml). Run `hermes pm repair`, then restart Hermes."),
    ).toEqual({ title: 'web-clipper isn’t working', description: 'It’s missing something it needs' })
  })

  it('says what happened, and not what to type, when Murmur doesn’t know it', () => {
    expect(readStartupNotice('⚠ The browser moved to its own settings. Run `hermes config show browser` to see them.')).toEqual({
      title: 'The browser moved to its own settings.',
    })
  })

  it('leaves out what a person has nothing to do with', () => {
    expect(say("✓ Memory provider 'mem0' moved out of core — installed its plugin from the catalog (memory.provider and your stored memories are unchanged; check its settings with `hermes memory status`).")).toBe(false)
    expect(say('This profile has Codex native compaction turned off. To let OpenAI compact long chats, run `hermes config set compression.codex_responses_native auto` for this profile on the gateway host. To keep Hermes summaries, leave the setting off.')).toBe(false)
    for (const show of [toast, toast.info, toast.success, toast.warning]) expect(show).not.toHaveBeenCalled()
  })

  it('goes by on its own when a plugin was updated', () => {
    expect(say(UPDATED)).toBe(true)
    expect(last('success')).toEqual(['Plugin updated', expect.objectContaining({ description: 'hindsight', duration: undefined, closeButton: false })])
  })

  it('is one line that stays, however many plugins weren’t', () => {
    for (const text of [UPDATED, REVIEW]) say(text)
    expect(last('info')).toEqual(['Plugin not updated', expect.objectContaining({ description: 'web-clipper needs your OK in Hermes', duration: Infinity, closeButton: true })])
    for (const text of [FAILED, NEWER]) say(text)
    expect(last('info')).toEqual(['3 plugins not updated', expect.objectContaining({ description: 'web-clipper, calendar-sync & home-lights' })])
    // In the one place, the good news before it included.
    const ids = [...toast.success.mock.calls, ...toast.info.mock.calls].map((call) => (call as Shown)[1].id)
    expect(new Set(ids).size).toBe(1)
    for (const [title, { description }] of toast.info.mock.calls as Shown[]) expect(`${title} ${description}`).not.toMatch(/`|terminal|Error|hermes /)
  })

  it('starts again once it’s put away, and forgets a plugin that got there after all', () => {
    say(REVIEW)
    last('info')[1].onDismiss?.()
    say(FAILED)
    expect(last('info')).toEqual(['Plugin not updated', expect.objectContaining({ description: 'calendar-sync' })])
    say(NEWER)
    say('✓ Plugins updated automatically: calendar-sync (1.0 → 1.1). Turn this off with `hermes plugins auto-update off`.')
    expect(last('info')).toEqual(['Plugin not updated', expect.objectContaining({ description: 'home-lights needs a newer Hermes' })])
    expect(toast.success).not.toHaveBeenCalled()
  })
})

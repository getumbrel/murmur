// The chat and the watch use the same words. The watch takes only the
// label, so it never needs the arguments or a preview of the work.
export type ToolCategory =
  | 'web'
  | 'browser'
  | 'terminal'
  | 'file'
  | 'code'
  | 'helper'
  | 'memory'
  | 'skill'
  | 'plan'
  | 'vision'
  | 'image'
  | 'voice'
  | 'message'
  | 'schedule'
  | 'question'
  | 'history'
  | 'mail'
  | 'app'
  | 'machine'
  | 'other'

type Rule = {
  label: string
  category: ToolCategory
  detail?: 'element' | 'goal' | 'prompt' | 'target' | 'name' | 'reason' | 'skill' | 'query' | 'path' | 'url' | 'site'
  /** Hermes's own one-line summary is jargon here (a shell command): never show it. */
  private?: boolean
  /** Verb that reads naturally with the detail: "Reading" + "notes.md". */
  verb?: string
  /** The detail is the point of its own card, so it's never cut short. */
  whole?: boolean
}

const RULES: Record<string, Rule> = {
  web_search: { label: 'Searching the web', category: 'web', detail: 'query' },
  web_extract: { label: 'Reading a page', category: 'web', detail: 'url' },
  web_crawl: { label: 'Reading a website', category: 'web', detail: 'url' },

  browser_navigate: { label: 'Opening a page', category: 'browser', detail: 'url' },
  // Hermes Desktop's preview pane; in Murmur what it opens shows under the step.
  desktop_preview: { label: 'Opening a page', category: 'browser', detail: 'url' },
  browser_click: { label: 'Clicking', category: 'browser', detail: 'element' },
  // (Not what it types, nor which keys: it can be a password.)
  browser_type: { label: 'Typing', category: 'browser' },
  browser_snapshot: { label: 'Looking at the page', category: 'browser' },
  browser_scroll: { label: 'Scrolling the page', category: 'browser' },
  browser_back: { label: 'Going back', category: 'browser' },
  browser_press: { label: 'Pressing a key', category: 'browser' },
  browser_vision: { label: 'Looking at the page', category: 'vision' },
  browser_get_images: { label: 'Collecting images', category: 'browser' },
  browser_close: { label: 'Closing the browser', category: 'browser' },
  // Hermes Desktop's page beside the chat: one tool that clicks, scrolls and types.
  drive_preview: { label: 'Using the page', category: 'browser' },
  // Hermes at a computer's own keyboard and mouse: one tool for all of it, typing included.
  computer_use: { label: 'Using a computer', category: 'machine' },

  terminal: { label: 'Running a command', category: 'terminal', detail: 'site', private: true },
  process: { label: 'Checking on a task', category: 'terminal' },
  // Hermes 0.21 renamed process, todo and cronjob; the old names still work.
  process_manage: { label: 'Checking on a task', category: 'terminal' },

  read_file: { label: 'Reading a file', verb: 'Reading', category: 'file', detail: 'path' },
  write_file: { label: 'Writing a file', verb: 'Writing', category: 'file', detail: 'path' },
  patch: { label: 'Editing a file', verb: 'Editing', category: 'file', detail: 'path' },
  search_files: { label: 'Searching files', category: 'file', detail: 'query' },

  execute_code: { label: 'Running code', category: 'code' },
  delegate_task: { label: 'Asking a helper', category: 'helper', detail: 'goal' },
  memory: { label: 'Remembering', category: 'memory' },
  skill_view: { label: 'Using a skill', category: 'skill', detail: 'skill' },
  skills_list: { label: 'Looking through its skills', category: 'skill' },
  skill_manage: { label: 'Updating its skills', category: 'skill', detail: 'skill' },
  todo: { label: 'Planning', category: 'plan' },
  todo_list: { label: 'Planning', category: 'plan' },
  vision_analyze: { label: 'Looking at the image', category: 'vision' },
  image_generate: { label: 'Making an image', category: 'image', detail: 'prompt' },
  text_to_speech: { label: 'Recording a voice note', category: 'voice' },
  send_message: { label: 'Sending a message', category: 'message', detail: 'target' },
  cronjob: { label: 'Scheduling', category: 'schedule', detail: 'name' },
  cronjob_manage: { label: 'Scheduling', category: 'schedule', detail: 'name' },
  clarify: { label: 'Asking you', category: 'question' },
  // The murmur-screen plugin: the agent asks the person to take over its browser.
  ask_for_a_hand: { label: 'Asking you for a hand', category: 'question', detail: 'reason', whole: true },
  session_search: { label: 'Looking through past chats', category: 'history', detail: 'query' },
}

const PREFIXES: [string, Rule][] = [
  ['browser_', { label: 'Using the browser', category: 'browser', detail: 'url' }],
  ['skill', { label: 'Using a skill', category: 'skill', detail: 'skill' }],
  ['web_', { label: 'Searching the web', category: 'web', detail: 'query' }],
]

export function stepRule(name: string) {
  return Object.hasOwn(RULES, name) ? RULES[name] : PREFIXES.find(([p]) => name.startsWith(p))?.[1]
}

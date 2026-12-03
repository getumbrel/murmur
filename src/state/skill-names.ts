// What skills are called on screen. Kept apart from skills.ts, which fetches
// them, so a chat's step labels (features/chat/tool-labels.ts) can say a
// skill's name without bringing the rest along.

// Words a name keeps as their makers write them.
const WORDS: Record<string, string> = {
  ai: 'AI',
  api: 'API',
  arxiv: 'arXiv',
  ascii: 'ASCII',
  claude: 'Claude',
  codex: 'Codex',
  csv: 'CSV',
  github: 'GitHub',
  google: 'Google',
  hermes: 'Hermes',
  himalaya: 'Himalaya',
  html: 'HTML',
  manim: 'Manim',
  microsoft: 'Microsoft',
  obsidian: 'Obsidian',
  openai: 'OpenAI',
  p5js: 'p5.js',
  pdf: 'PDF',
  pdfs: 'PDFs',
  qa: 'QA',
  teams: 'Teams',
  url: 'URL',
  youtube: 'YouTube',
}
// Names whose second word is part of a product's name.
const NAMES: Record<string, string> = {
  'claude-code': 'Claude Code',
  'claude-design': 'Claude Design',
  'google-workspace': 'Google Workspace',
  'microsoft-office': 'Microsoft Office',
}

/** "weekly-groceries" → "Weekly groceries"; "pdf" → "PDF". */
export function skillTitle(name: string) {
  if (NAMES[name]) return NAMES[name]
  const words = name.split(/[-_\s]+/).filter(Boolean)
  return words
    .map((w, i) => WORDS[w.toLowerCase()] ?? (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ')
}

export const CATEGORIES: Record<string, string> = {
  productivity: 'Productivity',
  email: 'Email',
  research: 'Research',
  'note-taking': 'Notes',
  media: 'Video and audio',
  creative: 'Creative',
  'social-media': 'Social media',
  web: 'The web',
  apple: 'Apple',
  'autonomous-ai-agents': 'AI tools',
  'software-development': 'Coding',
  devops: 'Servers',
}

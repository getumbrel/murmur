/** Whether a fenced block is a Mermaid diagram, to be drawn rather than shown as code. */
export const isDiagramFence = (className: string | undefined) =>
  /language-(\S+)/.exec(className ?? '')?.[1]?.toLowerCase() === 'mermaid'

/**
 * A block still being written whose first line hasn't ended: what it is
 * (code, or a diagram) isn't known until its name has arrived in full, so it
 * shows nothing for that moment rather than the wrong thing.
 */
export const isUnnamedYet = (code: string, incomplete: boolean) => incomplete && code === ''

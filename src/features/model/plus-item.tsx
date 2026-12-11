import { ChevronRight } from 'lucide-react'
import { IconChip, ModelsIcon } from '@/ui/icons'
import { PlusLine, type PlusItem } from '@/features/chat/plus-menu'
import { prettyModel, thinkingLabel, thinkingOf, type Thinking } from './names'
import { useModelOptions, useThinkingDefault, type ModelPick } from './use-models'

// The model in the composer's +, where a phone keeps it: there's one row for
// the words there, so what the chat thinks with sits first under photos and
// files, named underneath as the chip names it on a wide screen, with a
// chevron because it opens the same sheet (thinking included).

/** What the row says under "Model": "GPT‑6.1 Sol · Deep", or the way to one when the agent has none. Nothing while it's being read. */
export function modelLine(model: string | undefined, thinking: Thinking, settled: boolean): string | undefined {
  if (!model) return settled ? 'Choose a model' : undefined
  return thinking === 'auto' ? prettyModel(model) : `${prettyModel(model)} · ${thinkingLabel(thinking)}`
}

export function useModelPlusItem(
  agent: { id: string } | undefined,
  pick: ModelPick | undefined,
  effort: string | undefined,
  onOpen: () => void,
): PlusItem | undefined {
  const options = useModelOptions(agent?.id)
  const usual = useThinkingDefault(agent?.id).data
  if (!agent) return undefined
  const model = (pick ?? options.data?.current)?.model
  return {
    key: 'model',
    label: 'Model',
    icon: <IconChip icon={ModelsIcon} size={32} radius={10} />,
    detail: <PlusLine text={modelLine(model, thinkingOf(effort, usual), !options.isPending)} />,
    aside: <ChevronRight size={16} strokeWidth={2.25} aria-hidden className="flex-none text-ink-3" />,
    onSelect: onOpen,
  }
}

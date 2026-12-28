import { useState, type CSSProperties } from 'react'
import { SearchField } from '@/features/search/search-field'
import { ModelList } from '@/features/model/model-list'
import { prettyModel } from '@/features/model/names'
import { useModelOptions, type ModelPick } from '@/features/model/use-models'
import type { Agent } from '@/state/agents'
import { Buddy, BuddyStack } from '@/ui/buddy'
import { CheckRow, ListGroup } from '@/ui/list'
import { Sheet, SheetPin } from '@/ui/sheet'

export const usualModel = (agents: Agent[]) => `What ${agents.length > 1 ? 'each' : agents[0].name} always uses`

/** What an agent uses for the chats it starts itself in a project: whatever it always does, or a model just for those. */
export function SideModelSheet({ agents, hue, pick, open, onOpenChange, onPick }: {
  agents: Agent[]; hue: number; pick?: ModelPick
  open: boolean; onOpenChange: (open: boolean) => void; onPick: (pick: ModelPick | undefined) => void
}) {
  const [agent, ...others] = agents
  const options = useModelOptions(open ? agent.id : undefined)
  const [query, setQuery] = useState('')
  const usual = options.data?.current
  const count = options.data?.groups.reduce((n, g) => n + g.models.length, 0) ?? 0
  const choose = (next: ModelPick | undefined) => {
    onPick(next)
    onOpenChange(false)
  }
  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o)
        if (!o) setQuery('')
      }}
      title="Model"
      description={`For chats ${others.length ? 'an agent' : agent.name} starts by itself here.`}
    >
      <div className="hue-scope space-y-6 pt-3" style={{ '--hue': hue } as CSSProperties}>
        {count > 12 && (
          <SheetPin query={query}>
            <SearchField value={query} onValueChange={setQuery} placeholder="Search models" />
          </SheetPin>
        )}
        {!query && (
          <ListGroup>
            <CheckRow
              on={!pick}
              onToggle={() => choose(undefined)}
              icon={others.length ? <BuddyStack hues={agents.map((a) => a.hue)} seeds={agents.map((a) => a.id)} size={28} /> : <Buddy hue={agent.hue} seed={agent.id} size={28} />}
              title={usualModel(agents)}
              subtitle={!others.length && usual && prettyModel(usual.model)}
            />
          </ListGroup>
        )}
        <ModelList agent={agent.id} options={options} query={query} selected={pick} onPick={choose} />
      </div>
    </Sheet>
  )
}

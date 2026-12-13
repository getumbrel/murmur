import {expect,it,vi} from 'vitest'
import {renderToStaticMarkup} from 'react-dom/server'
import {setHermesIds} from '@/hermes/instance'
import {Suggestion} from './suggestion'
import {useGroupCandidates} from './groups'

const current=[{id:'vps~birch',name:'Birch',hue:22},{id:'vps~oak',name:'Oak',hue:33}]
const unsupported=[{id:'sky',name:'Sky',hue:44},{id:'skylark',name:'Skylark',hue:55}]
let roster: {isSuccess:boolean;data:typeof current;dataUpdatedAt:number}
let groupsAt = 1
vi.mock('@/state/agents',()=>({useAgents:()=>roster,useAgentsAsTheyAre:()=>roster.dataUpdatedAt>0?roster.data:undefined}))
vi.mock('@/state/groups',()=>({useGroupHosts:()=>['vps'],useGroupSummaries:()=>({isPending:false,isSuccess:true,dataUpdatedAt:groupsAt,data:[]}),foldGroups:()=>[]}))
vi.mock('@/state/sections',()=>({useSections:()=>[]}))
vi.mock('@/ui/orb',()=>({Orb:()=>null}))
vi.mock('@/features/templates/templates',()=>({TEMPLATES:[0,1,2,3].map(id=>({id,hue:22}))}))
setHermesIds(['env','vps'])
function Picker() {
  return <>{useGroupCandidates().map(agent=>agent.name).join(', ')}</>
}
function render(){
  const picker=renderToStaticMarkup(<Picker/>)
  const tip=renderToStaticMarkup(<Suggestion density="roomy" onNewAgent={()=>{}} onNewGroup={()=>{}}/>).replace(/<[^>]+>/g,'')
  return {picker,tip}
}
it('the names suggested for a group are choices in the picker',()=>{
  roster={isSuccess:true,data:[...unsupported,...current],dataUpdatedAt:1}
  const {picker,tip}=render()
  expect(picker).toBe('Birch, Oak')
  expect(tip).toContain('Bring Birch and Oak into one chat.')
})
it('the previous roster alone cannot offer a missing agent for a new group',()=>{
  roster={isSuccess:true,data:current,dataUpdatedAt:0}
  const {picker,tip}=render()
  expect.soft(picker).toBe('')
  expect(tip).toBe('')
})

it('waits for groups to answer before suggesting one', () => {
  roster={isSuccess:true,data:current,dataUpdatedAt:1}
  groupsAt = 0
  expect(render().tip).toBe('')
})

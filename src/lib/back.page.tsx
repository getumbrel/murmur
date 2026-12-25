import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Link, Route, Router } from 'wouter'
import { BackPill } from '@/features/onboarding/step'
import { Back } from '@/ui/bar'
import { ConfirmCard } from '@/ui/confirm-card'
import { Sheet } from '@/ui/sheet'
import { hearBack } from './back'
import { navigate, onMove, previous, useTransitionLocation } from './transitions'
import '../styles.css'

function Home() {
  const [step, setStep] = useState(1)
  return (
    <>
      <Link href="/chat/a">A</Link>
      <button onClick={() => navigate('/?agent=b', { state: { homePick: true } })}>Pick</button>
      {step > 1 && <BackPill onClick={() => setStep(step - 1)} />}
      <h1>Step {step}</h1>
      <button onClick={() => setStep(step + 1)}>Next</button>
    </>
  )
}

function Chat() {
  const [open, setOpen] = useState(false)
  const [more, setMore] = useState(false)
  return (
    <>
      <Back href="/" />
      <Link href="/chat/b">B</Link>
      <button onClick={() => setOpen(true)}>Sheet</button>
      <Sheet open={open} onOpenChange={setOpen} title="First view" back={more ? { label: 'First view', onBack: () => setMore(false) } : undefined}>
        {more ? (
          <ConfirmCard label="Delete" title="Delete this?" body="It’s gone for good." confirm="Yes" onConfirm={() => {}} />
        ) : (
          <button onClick={() => setMore(true)}>Second view</button>
        )}
      </Sheet>
    </>
  )
}

hearBack({ previous, onMove })
createRoot(document.getElementById('root')!).render(
  <Router hook={useTransitionLocation}>
    <Route path="/" component={Home} />
    <Route path="/chat/:id" component={Chat} />
  </Router>,
)

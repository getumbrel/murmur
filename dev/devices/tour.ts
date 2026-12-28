// What's run when no script is named: the first page, connecting, Home, an answer coming in, and Settings.

import { Watch } from './apple.ts'
import type { Script } from './device.ts'

const tour: Script = async ({ device, home }) => {
  await device.sees('Murmur').catch(() => {})
  await device.shot('first-page')

  await home.chat('Plan a quiet weekend in Lisbon', 'Saturday: the tile museum before it fills up, then lunch in Marvila. Sunday: the ferry to Cacilhas, and dinner by the water.', 'A weekend in Lisbon')
  await home.chat('What’s the best way to keep basil alive?', 'Water it from below, keep it in the brightest window you have, and pinch the tops off every week.', 'Keeping basil alive')
  home.answers('What should I cook tonight?', 'How about lemon and chickpea soup? It takes half an hour, and you have everything but the lemons.', 'Dinner tonight')
  await device.connect(home)
  await device.sees('Keeping basil alive')
  await device.shot('home')
  if (device instanceof Watch) {
    await device.film('a-chat', async () => {
      await device.tap('Keeping basil alive')
      await device.sees('brightest')
    })
    return device.shot('chat')
  }

  await device.film('an-answer', async () => {
    await device.tap('New chat')
    await device.tap('Message Hermes')
    await device.type('What should I cook tonight?')
    await device.tap('Send')
    await device.sees('everything but the lemons', 60)
    await device.gone('Stop')
  })
  await device.shot('chat')

  // On a phone a chat has the whole screen, and Settings is on Home.
  if (await device.page(() => innerWidth < 840)) await device.tap('Back')
  await device.tap('Settings')
  await device.sees('Appearance')
  await device.shot('settings')
}

export default tour

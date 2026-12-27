import { bringBack, carries, isCarried, signInAgain } from './carry'
import '../styles.css'

// One part of the app that carries messages through a sign-in, and one whose screen comes later (carry.test.ts).

type Message = { id: string; file?: File }
let waiting: Message[] = []
const back: { name: string; id: string; file?: string }[] = []
const part = (name: string) =>
  carries<Message>(name, {
    take: () => (name === 'messages' ? waiting : waiting.map(({ id }) => ({ id: `late-${id}` }))),
    bring: async (all) => {
      for (const { id, file } of all) back.push({ name, id, file: file && `${file.name} ${file.type} ${await file.text()}` })
    },
  })

part('messages')
Object.assign(window, {
  back,
  isCarried,
  signIn: (messages: Message[]) => {
    waiting = messages
    part('late')
    void signInAgain()
  },
  late: () => part('late'),
  bringBack,
})

import { hermesOf } from './instance'

// Leave connections free for opening a chat, sending and searching. All the
// lists that read ahead share these two places on each Hermes.
const queues = new Map<string | null, { busy: number; waiting: (() => void)[] }>()

export async function background<T>(agent: string, read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const server = hermesOf(agent)
  const queue = queues.get(server) ?? { busy: 0, waiting: [] }
  queues.set(server, queue)
  if (queue.busy < 2) queue.busy++
  else await new Promise<void>(go => queue.waiting.push(go))
  try {
    signal?.throwIfAborted()
    return await read()
  } finally {
    const next = queue.waiting.shift()
    if (next) next()
    else {
      queue.busy--
      if (!queue.busy) queues.delete(server)
    }
  }
}

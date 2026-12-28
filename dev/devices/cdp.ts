// A page over Chrome's DevTools protocol, for the apps that have Chrome inside: Android's web view and the desktop
// app. Playwright speaks it too, but makes a page light, whatever the device is.

import { once } from 'node:events'

type Target = { id: string; type: string; url: string; description?: string; webSocketDebuggerUrl: string }

export class Pages {
  private readonly address: string
  private readonly known = new Map<string, Promise<Page>>()

  constructor(port: number | string) {
    this.address = `http://127.0.0.1:${port}`
  }

  /** The one a person sees: `pick` chooses among those there are. */
  async current(pick: (targets: Target[]) => Target | undefined) {
    const targets = (await (await fetch(`${this.address}/json`)).json()) as Target[]
    const target = pick(targets.filter((one) => one.type === 'page'))
    if (!target) throw new Error('No page is open')
    let page = this.known.get(target.id)
    if (!page) {
      page = Page.open(target.webSocketDebuggerUrl, () => this.known.delete(target.id))
      this.known.set(target.id, page)
    }
    return page
  }
}

export class Page {
  private readonly socket: WebSocket
  private readonly waiting = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>()
  private asked = 0

  private constructor(socket: WebSocket) {
    this.socket = socket
  }

  static async open(address: string, closed: () => void) {
    const socket = new WebSocket(address)
    const page = new Page(socket)
    socket.addEventListener('message', ({ data }) => {
      const { id, result, error } = JSON.parse(String(data)) as { id?: number; result?: unknown; error?: { message: string } }
      const asked = page.waiting.get(id!)
      page.waiting.delete(id!)
      if (error) asked?.reject(new Error(error.message))
      else asked?.resolve(result)
    })
    socket.addEventListener('close', () => {
      closed()
      for (const { reject } of page.waiting.values()) reject(new Error('The page is gone'))
    })
    await Promise.race([once(socket, 'open'), once(socket, 'error').then(() => Promise.reject(new Error('The page can’t be reached')))])
    return page
  }

  send<Result>(method: string, params: object = {}) {
    return new Promise<Result>((resolve, reject) => {
      const id = ++this.asked
      this.waiting.set(id, { resolve: resolve as (result: unknown) => void, reject })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate(expression: string) {
    const { result, exceptionDetails } = await this.send<{ result: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text: string } }>(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
    )
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
}

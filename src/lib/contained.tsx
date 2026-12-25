import { Component, type ReactNode } from 'react'

type Props = {
  children: ReactNode
  /** What's there instead of what can't be drawn. */
  fallback: ReactNode
  /** What it's drawn from: once that changes, it's tried again. */
  of?: unknown
}

/** One thing that can't be drawn doesn't take everything around it along: left to itself, React empties the whole page. */
export class Contained extends Component<Props, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError = () => ({ failed: true })

  componentDidUpdate(before: Props, { failed }: { failed: boolean }) {
    if (failed && before.of !== this.props.of) this.setState({ failed: false })
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

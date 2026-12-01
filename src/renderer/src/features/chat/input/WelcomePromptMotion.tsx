import { Component, createRef } from 'react'
import type { RefObject } from 'react'

interface WelcomePromptMotionProps {
  expanded: boolean
  textRegionRef: RefObject<HTMLDivElement | null>
}

interface PromptSnapshot {
  shell: DOMRect
  text: DOMRect | undefined
  radiusX: number
  radiusY: number
}

const motionOptions = {
  duration: 360,
  easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
  fill: 'both'
} as const

function readRadius(shell: HTMLDivElement): [number, number] {
  const [horizontal, vertical = horizontal] = getComputedStyle(shell).borderTopLeftRadius.split(' ')
  return [Number.parseFloat(horizontal) || 0, Number.parseFloat(vertical) || 0]
}

export class WelcomePromptMotion extends Component<WelcomePromptMotionProps, object, PromptSnapshot | null> {
  private readonly shellRef = createRef<HTMLDivElement>()
  private reducedMotion: MediaQueryList | undefined
  private resizeObserver: ResizeObserver | undefined
  private shellAnimation: Animation | undefined
  private textAnimation: Animation | undefined

  componentDidMount(): void {
    this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    this.reducedMotion?.addEventListener('change', this.settle)
    window.addEventListener('resize', this.settle)
  }

  componentWillUnmount(): void {
    this.reducedMotion?.removeEventListener('change', this.settle)
    window.removeEventListener('resize', this.settle)
    this.settle()
  }

  settle = (): void => {
    this.resizeObserver?.disconnect()
    this.resizeObserver = undefined
    this.shellAnimation?.cancel()
    this.textAnimation?.cancel()
    this.shellAnimation = undefined
    this.textAnimation = undefined
    this.shellRef.current?.parentElement?.removeAttribute('data-welcome-morphing')
  }

  // A reversal must sample the old visual box before React commits the new dimensions.
  getSnapshotBeforeUpdate(previous: WelcomePromptMotionProps): PromptSnapshot | null {
    const shell = this.shellRef.current
    if (previous.expanded === this.props.expanded || !shell?.animate || this.reducedMotion?.matches) {
      return null
    }

    const rect = shell.getBoundingClientRect()
    if (!rect.width || !rect.height) return null

    const [radiusX, radiusY] = readRadius(shell)
    return {
      shell: rect,
      text: this.props.textRegionRef.current?.getBoundingClientRect(),
      radiusX: radiusX * rect.width / shell.offsetWidth,
      radiusY: radiusY * rect.height / shell.offsetHeight
    }
  }

  componentDidUpdate(previous: WelcomePromptMotionProps, _state: object, snapshot: PromptSnapshot | null): void {
    if (previous.expanded === this.props.expanded) return
    this.settle()

    const shell = this.shellRef.current
    const surface = shell?.parentElement
    if (!snapshot || !shell || !surface) return

    const target = shell.getBoundingClientRect()
    if (!target.width || !target.height) return

    const scaleX = snapshot.shell.width / target.width
    const scaleY = snapshot.shell.height / target.height
    const x = snapshot.shell.left - target.left
    const y = snapshot.shell.top - target.top
    const [radiusX, radiusY] = readRadius(shell)
    const targetWidth = surface.offsetWidth
    const targetHeight = surface.offsetHeight

    surface.setAttribute('data-welcome-morphing', '')
    const animation = shell.animate([0, 0.5, 1].map(offset => {
      const remaining = 1 - offset
      const sx = scaleX * remaining + offset
      const sy = scaleY * remaining + offset
      const rx = (snapshot.radiusX * remaining + radiusX * offset) / sx
      const ry = (snapshot.radiusY * remaining + radiusY * offset) / sy
      return {
        offset,
        transform: `translate(${x * remaining}px, ${y * remaining}px) scale(${sx}, ${sy})`,
        borderRadius: `${rx}px / ${ry}px`
      }
    }), motionOptions)
    this.shellAnimation = animation
    animation.onfinish = (): void => {
      if (this.shellAnimation === animation) this.settle()
    }

    const text = this.props.textRegionRef.current
    if (text && snapshot.text) {
      const targetText = text.getBoundingClientRect()
      this.textAnimation = text.animate([
        { transform: `translate(${snapshot.text.left - targetText.left}px, ${snapshot.text.top - targetText.top}px)` },
        { transform: 'translate(0, 0)' }
      ], motionOptions)
    }

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (surface.offsetWidth !== targetWidth || surface.offsetHeight !== targetHeight) this.settle()
      })
      this.resizeObserver.observe(surface)
    }
  }

  render(): React.JSX.Element {
    return <div ref={this.shellRef} className="shared-prompt-welcome-shell" aria-hidden="true" />
  }
}

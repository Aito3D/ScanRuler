// SPDX-License-Identifier: AGPL-3.0-only
// The mouse in the 3D views, as in Fusion 360 and Eitri v2: the middle button moves the view and, with
// Shift, turns it; the wheel zooms at the pointer; the left button only picks, the right one is the menu's.
import * as THREE from 'three'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'

/**
 * What a wheel event asks for: a mouse wheel or a pinch zooms, two fingers on a trackpad move the view
 * and, with Shift, turn it.
 * shortcut: a mouse wheel is told by its legacy delta, a multiple of 120; add a setting if a device is misread.
 */
export function wheelGesture(ev: { ctrlKey: boolean; shiftKey: boolean; deltaMode: number; wheelDeltaX?: number; wheelDeltaY?: number }): 'zoom' | 'pan' | 'turn' {
  const notch = (d: number | undefined) => d === undefined || d % 120 === 0
  const mouse = ev.deltaMode !== 0 || (notch(ev.wheelDeltaX) && notch(ev.wheelDeltaY))
  if (ev.ctrlKey || mouse) return 'zoom'
  return ev.shiftKey ? 'turn' : 'pan'
}

/** Gives `controls` these gestures; `turn` turns the view by a drag of so many pixels. Returns what takes them off. */
export function navigate(controls: OrbitControls, el: HTMLElement, turn: (dx: number, dy: number) => void): () => void {
  controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: null }
  controls.zoomToCursor = true
  const onWheel = (ev: WheelEvent) => {
    // Always: OrbitControls lets the wheel through during a middle drag, and a sideways swipe would then go back in history.
    ev.preventDefault()
    const gesture = wheelGesture(ev)
    if (gesture === 'zoom') {
      // Rolling away from oneself zooms out, the reverse of OrbitControls; a pinch keeps the fingers' direction.
      controls.zoomSpeed = ev.ctrlKey ? 1 : -1
      return
    }
    ev.stopImmediatePropagation()
    controls.dispatchEvent({ type: 'start' })
    if (gesture === 'turn') turn(-ev.deltaX, -ev.deltaY)
    else {
      // shortcut: OrbitControls' own pan, an internal of three r180; check it when three is upgraded.
      ;(controls as unknown as { _pan(x: number, y: number): void })._pan(-ev.deltaX, -ev.deltaY)
      controls.update()
    }
    controls.dispatchEvent({ type: 'end' })
  }
  // The middle button would start the browser's autoscroll where the page scrolls.
  const onMouseDown = (ev: MouseEvent) => {
    if (ev.button === 1) ev.preventDefault()
  }
  // Captured: before OrbitControls' own listener, which zooms on every wheel event.
  el.addEventListener('wheel', onWheel, { capture: true, passive: false })
  el.addEventListener('mousedown', onMouseDown)
  return () => {
    el.removeEventListener('wheel', onWheel, { capture: true })
    el.removeEventListener('mousedown', onMouseDown)
  }
}

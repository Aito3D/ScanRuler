// SPDX-License-Identifier: AGPL-3.0-only
// The 3D view's layers, built from plain data: the model as the view draws it,
// note pins, the origin's axes and planes, and a picked face or edge lit up.
import * as THREE from 'three'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'

/** The model as a solid, its CAD edges, and the same edges dashed through the faces (hidden lines, drawn when the style asks). */
export function modelGroup(faces: THREE.BufferGeometry, lines: THREE.BufferGeometry): THREE.Group {
  const solid = new THREE.Mesh(faces, new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }))
  solid.name = 'solid'
  const edges = new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ color: '#ffcf6b' }))
  edges.name = 'edges'
  lines.computeBoundingSphere()
  const dash = (lines.boundingSphere?.radius ?? 50) / 90
  const hidden = new THREE.LineSegments(lines, new THREE.LineDashedMaterial({ dashSize: dash, gapSize: dash, transparent: true, opacity: 0.45, depthTest: false }))
  hidden.computeLineDistances()
  hidden.name = 'hiddenEdges'
  hidden.renderOrder = 2
  return new THREE.Group().add(solid, edges, hidden)
}

/** Each pin a faint halo of its radius around a dot. */
export function pinsGroup(pins: { point: [number, number, number]; radius: number; color: string }[]): THREE.Group {
  const group = new THREE.Group()
  for (const m of pins) {
    const halo = new THREE.Mesh(new THREE.SphereGeometry(m.radius, 24, 16), new THREE.MeshBasicMaterial({ color: m.color, transparent: true, opacity: 0.22, depthWrite: false }))
    const dot = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.3, m.radius / 8), 12, 8), new THREE.MeshBasicMaterial({ color: m.color }))
    halo.position.set(...m.point)
    dot.position.set(...m.point)
    group.add(halo, dot)
  }
  return group
}

/** The model's origin: X, Y, Z as arrows with their letters, and the three origin planes faintly, `L` long. */
export function originGroup(L: number): THREE.Group {
  const group = new THREE.Group()
  const axes: [THREE.Vector3, string, string][] = [
    [new THREE.Vector3(1, 0, 0), '#e5523f', 'X'],
    [new THREE.Vector3(0, 1, 0), '#34b874', 'Y'],
    [new THREE.Vector3(0, 0, 1), '#4f86f7', 'Z'],
  ]
  for (const [dir, color, name] of axes) {
    const arrow = new THREE.ArrowHelper(dir, new THREE.Vector3(), L, color, L * 0.08, L * 0.04)
    arrow.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined
      if (m) Object.assign(m, { depthTest: false, transparent: true })
      o.renderOrder = 5
    })
    group.add(arrow)
    const c = document.createElement('canvas')
    c.width = c.height = 64
    const g = c.getContext('2d')!
    g.font = 'bold 44px system-ui, sans-serif'
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillStyle = color
    g.fillText(name, 32, 34)
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }))
    label.scale.setScalar(L * 0.14)
    label.position.copy(dir).multiplyScalar(L * 1.12)
    label.renderOrder = 6
    group.add(label)
  }
  // Origin planes: XY, XZ, YZ, each a faint square in its colour's blend.
  const planes: [THREE.Euler, string][] = [
    [new THREE.Euler(0, 0, 0), '#4f86f7'],
    [new THREE.Euler(Math.PI / 2, 0, 0), '#34b874'],
    [new THREE.Euler(0, Math.PI / 2, 0), '#e5523f'],
  ]
  for (const [rot, color] of planes) {
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(L, L).translate(L / 2, L / 2, 0), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false }))
    quad.rotation.copy(rot)
    // Turned about X, the square already lies on +X +Z; turned about Y it lands on -Z, so it is mirrored back.
    if (rot.y) quad.scale.x = -1
    group.add(quad)
  }
  const dot = new THREE.Mesh(new THREE.SphereGeometry(L * 0.025, 16, 12), new THREE.MeshBasicMaterial({ color: '#ffffff', depthTest: false }))
  dot.renderOrder = 6
  group.add(dot)
  return group
}

/** One B-rep face of the model, its triangles copied (`faceOf` names each triangle's face), drawn over everything. */
export function litFace(faces: THREE.BufferGeometry, faceOf: Uint32Array, face: number, color: string): THREE.Mesh {
  const index = faces.getIndex()!.array
  const src = faces.getAttribute('position').array
  const tris: number[] = []
  for (let k = 0; k < faceOf.length; k++)
    if (faceOf[k] === face) for (const c of [index[k * 3], index[k * 3 + 1], index[k * 3 + 2]]) tris.push(src[c * 3], src[c * 3 + 1], src[c * 3 + 2])
  const m = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(tris, 3)), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45, depthTest: false, side: THREE.DoubleSide }))
  m.renderOrder = 9
  return m
}

/** One B-rep edge of the model, its segments copied (`edgeOf` names each segment's edge), drawn over everything. */
export function litEdge(lines: THREE.BufferGeometry, edgeOf: Uint32Array, edge: number, color: string): THREE.LineSegments {
  const src = lines.getAttribute('position').array
  const seg: number[] = []
  for (let k = 0; k < edgeOf.length; k++) if (edgeOf[k] === edge) for (let j = k * 6; j < k * 6 + 6; j++) seg.push(src[j])
  const l = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(seg, 3)), new THREE.LineBasicMaterial({ color, depthTest: false }))
  l.renderOrder = 10
  return l
}

/** One B-rep edge as litEdge draws it, but `px` screen pixels wide: a plain WebGL line is one pixel, too thin to see a circle lit. */
export function thickEdge(lines: THREE.BufferGeometry, edgeOf: Uint32Array, edge: number, color: string, px = 3): LineSegments2 {
  const thin = litEdge(lines, edgeOf, edge, color)
  const g = new LineSegmentsGeometry().setPositions(thin.geometry.getAttribute('position').array as Float32Array)
  thin.geometry.dispose()
  ;(thin.material as THREE.Material).dispose()
  const l = new LineSegments2(g, new LineMaterial({ linewidth: px, depthTest: false }))
  l.material.color = new THREE.Color(color)
  l.renderOrder = 10
  return l
}

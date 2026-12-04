// SPDX-License-Identifier: AGPL-3.0-only
// How the model is drawn, as a CAD program offers it: a visual style (shaded,
// with its edges, with its hidden edges too, see-through, wireframe), a
// material preset, optionally in another colour, and a lighting preset.
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'

export type VisualStyle = 'shaded' | 'shadedEdges' | 'shadedHidden' | 'transparent' | 'wireframe'
export type MaterialPreset = 'plastic' | 'aluminium' | 'anodised' | 'steel' | 'brass' | 'clay'
export type LightingPreset = 'studio' | 'soft' | 'contrast'

export type ColorPreset = 'blue' | 'red' | 'green' | 'grey' | 'black' | 'white'

export interface Look {
  style: VisualStyle
  material: MaterialPreset
  /** Paints the material another colour; null keeps the material's own. */
  color: ColorPreset | null
  lighting: LightingPreset
}

export const DEFAULT_LOOK: Look = { style: 'shadedEdges', material: 'plastic', color: null, lighting: 'studio' }

export const COLORS: Record<ColorPreset, string> = {
  blue: '#3a78d8',
  red: '#d64541',
  green: '#3fa55b',
  grey: '#8c939a',
  black: '#25282c',
  white: '#eef0f2',
}
export const STYLES: VisualStyle[] = ['shaded', 'shadedEdges', 'shadedHidden', 'transparent', 'wireframe']
export const LIGHTINGS: LightingPreset[] = ['studio', 'soft', 'contrast']

/** Physically based settings per preset; metals take their colour from what they reflect, so they need the environment. */
export const MATERIALS: Record<MaterialPreset, { color: string; metalness: number; roughness: number; clearcoat: number; edge: string }> = {
  plastic: { color: '#d9a441', metalness: 0, roughness: 0.38, clearcoat: 0.35, edge: '#3b2c0c' },
  aluminium: { color: '#c9ced4', metalness: 1, roughness: 0.32, clearcoat: 0, edge: '#2a2e33' },
  // Satin anodised: the oxide layer scatters light into a broad, soft highlight.
  anodised: { color: '#bfc4ca', metalness: 0.85, roughness: 0.55, clearcoat: 0, edge: '#2a2e33' },
  steel: { color: '#9aa1a8', metalness: 1, roughness: 0.14, clearcoat: 0, edge: '#1d2024' },
  brass: { color: '#d6b25e', metalness: 1, roughness: 0.25, clearcoat: 0, edge: '#3a2c0a' },
  clay: { color: '#b9b4ad', metalness: 0, roughness: 0.9, clearcoat: 0, edge: '#3d3a36' },
}

/** Environment strength, sky light and key light per lighting preset. */
const LIGHTS: Record<LightingPreset, { env: number; hemi: number; key: number }> = {
  studio: { env: 1, hemi: 0.6, key: 1.4 },
  soft: { env: 0.6, hemi: 1.6, key: 0.5 },
  contrast: { env: 0.35, hemi: 0.25, key: 2.8 },
}

/** The studio room every metal reflects, made once per renderer. */
export function makeEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer)
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  pmrem.dispose()
  return env
}

export function applyLighting(scene: THREE.Scene, hemi: THREE.HemisphereLight, key: THREE.DirectionalLight, preset: LightingPreset): void {
  const l = LIGHTS[preset]
  scene.environmentIntensity = l.env
  hemi.intensity = l.hemi
  key.intensity = l.key
}

/** Draws the model group (its `solid`, `edges` and `hiddenEdges`) in a style and material.
 *  `solidWanted`: whether the view wants the faces at all (over the scan, only the edges show).
 *  `opacity`: the user's model opacity, on top of the style's own. */
export function applyLook(model: THREE.Object3D, look: Look, solidWanted: boolean, opacity = 1): void {
  const solid = model.getObjectByName('solid') as THREE.Mesh | undefined
  const edges = model.getObjectByName('edges') as THREE.LineSegments | undefined
  const hidden = model.getObjectByName('hiddenEdges') as THREE.LineSegments | undefined
  if (!solid || !edges) return
  const m = MATERIALS[look.material]
  const mat = solid.material as THREE.MeshPhysicalMaterial
  const painted = look.color && COLORS[look.color] ? new THREE.Color(COLORS[look.color]) : null
  mat.color.set(painted ?? m.color)
  mat.metalness = m.metalness
  mat.roughness = m.roughness
  mat.clearcoat = m.clearcoat
  const see = look.style === 'transparent' || opacity < 1
  mat.transparent = see
  mat.opacity = (look.style === 'transparent' ? 0.35 : 1) * opacity
  mat.depthWrite = !see
  mat.needsUpdate = true
  const faces = solidWanted && look.style !== 'wireframe'
  solid.visible = faces
  // Without faces the edges are the model: always drawn, bright.
  edges.visible = !faces || look.style !== 'shaded'
  // On a painted face the edge is a darker shade of it, or a light one on a dark colour, so it stays visible.
  const edge = painted ? (painted.getHSL({ h: 0, s: 0, l: 0 }).l < 0.3 ? '#9aa1a8' : painted.clone().multiplyScalar(0.3)) : m.edge
  ;(edges.material as THREE.LineBasicMaterial).color.set(faces && !see ? edge : '#ffcf6b')
  if (hidden) {
    hidden.visible = faces && (look.style === 'shadedHidden' || see)
    // Light grey whatever the material: dark dashes vanish against the dark background.
    ;(hidden.material as THREE.LineDashedMaterial).color.set(see ? '#ffcf6b' : '#c9ced4')
  }
}

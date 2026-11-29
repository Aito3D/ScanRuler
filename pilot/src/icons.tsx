// SPDX-License-Identifier: AGPL-3.0-only
// The few line icons the pilot window uses, drawn on a 24-unit grid.
const PATHS = {
  frame: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  ortho: 'M4 7l8-4 8 4v10l-8 4-8-4zM4 7l8 4 8-4M12 11v10',
  persp: 'M3 8l9-5 9 5-3 10H6zM12 3v15M3 8l9 4 9-4',
  ruler: 'M3 17L17 3l4 4L7 21zM7 13l2 2M10 10l2 2M13 7l2 2',
  probe: 'M12 3v5M12 16v5M3 12h5M16 12h5M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  section: 'M3 12h18M6 8l6-5 6 5M6 16l6 5 6-5',
  grid: 'M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18',
  camera: 'M4 7h4l2-3h4l2 3h4v13H4zM12 10a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7',
  keyboard: 'M2 6h20v12H2zM6 10h1M10 10h1M14 10h1M18 10h1M7 14h10',
  close: 'M6 6l12 12M18 6L6 18',
  bell: 'M6 17V11a6 6 0 0 1 12 0v6l2 2H4zM10 21h4',
  bellOff: 'M6 17V11a6 6 0 0 1 9-5.2M18 11v6l2 2H4M10 21h4M3 3l18 18',
  flip: 'M7 4v16M7 4L3 8M7 4l4 4M17 20V4M17 20l-4-4M17 20l4-4',
  target: 'M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0-16 0M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  pin: 'M12 21s-6-6.2-6-11a6 6 0 0 1 12 0c0 4.8-6 11-6 11zM12 10m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  chevron: 'M9 6l6 6-6 6',
  chevronLeft: 'M15 6l-6 6 6 6',
  plus: 'M12 5v14M5 12h14',
  origin: 'M6 18V5M6 18h13M6 18l-3.5 3.5M6 5l-2 2.5M6 5l2 2.5M19 18l-2.5-2M19 18l-2.5 2',
  upload: 'M12 16V4M7 9l5-5 5 5M4 16v4h16v-4',
  angle: 'M4 20h16M4 20L15 5M10 20a6 6 0 0 0-2.5-4.8',
  feature: 'M12 12m-7 0a7 7 0 1 0 14 0a7 7 0 1 0-14 0M5 12h14M12 9v6',
  profile: 'M3 17c3 0 3-8 6-8s3 6 6 6 3-4 6-4M3 21h18',
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  )
}

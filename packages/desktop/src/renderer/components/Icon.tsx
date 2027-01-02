/** Line icons from Lucide (ISC licence), one size and stroke everywhere. */
const PATHS = {
  ban: ['M4.93 4.93l14.14 14.14', 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z'],
  clock: ['M12 6v6l4 2', 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z'],
  trash: ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'],
  close: ['M18 6 6 18', 'M6 6l12 12'],
  search: ['m21 21-4.3-4.3', 'M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16Z'],
  check: ['M20 6 9 17l-5-5'],
  alert: ['M12 8v4', 'M12 16h.01', 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z'],
  down: ['m6 9 6 6 6-6'],
  up: ['m18 15-6-6-6 6'],
  right: ['m9 18 6-6-6-6'],
  left: ['m15 18-6-6 6-6'],
  sword: ['m14.5 17.5-11.5-11.5V3h3l11.5 11.5', 'm13 19 6-6', 'm16 16 4 4', 'm19 21 2-2'],
  gem: ['M6 3h12l4 6-10 13L2 9Z', 'M2 9h20'],
  gift: ['M3 8h18v4H3z', 'M12 8v13', 'M19 12v9H5v-9', 'M12 8C9 8 7 7 7 5.5S9.5 3 12 8c2.500-5 5-4 5-2.500S15 8 12 8'],
  star: ['m12 3 2.700 5.700 6.300.9-4.500 4.400 1 6.200L12 17.300 6.500 20.200l1-6.200L3 9.600l6.300-.9Z'],
  video: ['m16 13 5 3V8l-5 3', 'M3 6h13v12H3z'],
  play: ['M7 4v16l13-8Z'],
  pause: ['M8 5v14', 'M16 5v14'],
  stop: ['M6 6h12v12H6z'],
  volume: ['M11 5 6 9H3v6h3l5 4Z', 'M15.5 8.500a5 5 0 0 1 0 7', 'M18.500 5.500a9 9 0 0 1 0 13'],
  muted: ['M11 5 6 9H3v6h3l5 4Z', 'm22 9-6 6', 'm16 9 6 6'],
  settings: ['M4 7h9', 'M17 7h3', 'M4 17h3', 'M11 17h9', 'M15 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z', 'M9 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z'],
  pin: ['M12 17v5', 'M9 3h6l-1 7 3 3v4H7v-4l3-3Z'],
  popout: ['M21 10V5H3v14h7', 'M13 13h8v6h-8z'],
  theatre: ['M3 6h18v12H3z', 'M15 6v12'],
  expand: ['M8 3H3v5', 'M16 3h5v5', 'M8 21H3v-5', 'M16 21h5v-5'],
  shrink: ['M3 8h5V3', 'M21 8h-5V3', 'M3 16h5v5', 'M21 16h-5v5'],
} as const;

export type IconName = keyof typeof PATHS;

export function isIconName(value: string): value is IconName {
  return Object.hasOwn(PATHS, value);
}

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

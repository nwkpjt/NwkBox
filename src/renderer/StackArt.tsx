import { memo } from 'react'

// Project the same symbol used in the sidebar onto the top plate.
export const StackArt = memo(function StackArt() {
  return (
    <svg aria-hidden className="stack-art" viewBox="0 0 448 184" fill="none">
      <defs>
        <pattern id="plane" width="48" height="24" patternUnits="userSpaceOnUse">
          <path d="M0 0 48 24M48 0 0 24" stroke="currentColor" strokeWidth=".6" opacity=".34" />
          <circle cx="24" cy="12" r="1.1" fill="currentColor" />
        </pattern>
        <linearGradient id="copper" x2=".8" y2="1">
          <stop stopColor="#ffba72" />
          <stop offset="1" stopColor="#ff691b" />
        </linearGradient>
        <pattern id="hatch" width="4" height="4" patternUnits="userSpaceOnUse">
          <path d="M0 4 4 0" stroke="currentColor" strokeWidth=".7" />
        </pattern>
        <g id="plate" stroke="currentColor" strokeLinejoin="round">
          <path d="M-78 0 0 39 78 0V10L0 49 -78 10Z" fill="var(--panel)" />
          <path d="M0 39 78 0V10L0 49Z" fill="currentColor" fillOpacity=".42" />
          <path d="M-78 0 0 -39 78 0 0 39Z" />
          <path d="M-64 12 -46 21M-42 23 -39 24.5" strokeWidth="2" />
        </g>
      </defs>
      <rect width="448" height="184" fill="url(#plane)" opacity=".55" />
      <g stroke="currentColor" strokeDasharray="3 5">
        <path d="M186 36V173M342 36V174M264 0V184M0 6 264 138 448 46M0 138 264 6 448 98" />
      </g>
      <g stroke="currentColor">
        <path d="M44 76H68L140 112H189M318 112H366L402 94H448M120 45H160L195 62" />
        <path d="M112 108 136 96 160 108 136 120Z M354 66 378 54 402 66 378 78Z" fill="url(#hatch)" />
        <path d="M68 76h-5m5 0h5m-5-5v10M402 94h-5m5 0h5m-5-5v10" strokeWidth="2" />
      </g>
      {[2, 1, 0].map((n) => (
        <g className="plate" key={n} transform={'translate(264 ' + (48 + n * 34) + ')'}>
          <use href="#plate" fill={n ? 'var(--surface)' : 'url(#copper)'} />
          {n ? (
            <path d="M-77 0 0 -38 77 0 0 38Z" fill="url(#hatch)" opacity={n === 1 ? 0.9 : 0.5} />
          ) : (
            <use
              href="#nwk-symbol"
              width="42"
              height="42"
              transform="translate(0 -21) matrix(1 .5 -1 .5 0 0)"
              color="#222226"
            />
          )}
        </g>
      ))}
    </svg>
  )
})

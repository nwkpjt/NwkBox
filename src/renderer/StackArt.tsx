import { memo } from 'react'

// A single projected surface for both the welcome screen and an empty chat.
// Keep the lettering and the inlay sourced from the owner's original SVG.
export const StackArt = memo(function StackArt() {
  return (
    <svg aria-hidden className="stack-art" viewBox="0 0 256 188" fill="none">
      <defs>
        <linearGradient id="lid" x1=".1" x2=".8" y2="1">
          <stop stopColor="#585a60" />
          <stop offset=".4" stopColor="#35373d" />
          <stop offset="1" stopColor="#222327" />
        </linearGradient>
        <linearGradient id="edge">
          <stop stopColor="#232428" />
          <stop offset=".055" stopColor="#383a40" />
          <stop offset=".43" stopColor="#292a30" />
          <stop offset=".5" stopColor="#202125" />
          <stop offset=".6" stopColor="#111216" />
          <stop offset=".96" stopColor="#191a1e" />
          <stop offset="1" stopColor="#0c0d10" />
        </linearGradient>
        <linearGradient id="thread">
          <stop stopColor="#a23805" />
          <stop offset=".18" stopColor="#ff650d" />
          <stop offset=".49" stopColor="#ffbc6c" />
          <stop offset=".68" stopColor="#ff771f" />
          <stop offset="1" stopColor="#9b2d05" />
        </linearGradient>
        <linearGradient id="bevel" x1=".4" y1="0" x2=".65" y2="1">
          <stop stopColor="#a0a1a6" />
          <stop offset=".6" stopColor="#686970" />
          <stop offset="1" stopColor="#35363e" />
        </linearGradient>
        <radialGradient id="ground">
          <stop stopColor="#070709" stopOpacity=".76" />
          <stop offset="1" stopColor="#070709" stopOpacity="0" />
        </radialGradient>
        <filter id="shimmer" x="-30%" y="-70%" width="160%" height="240%">
          <feGaussianBlur stdDeviation="4" />
        </filter>
        <path
          id="face"
          d="M-82-9 -17-43 Q0-52 17-43 L82-9 Q99 0 82 9 L17 43 Q0 52-17 43 L-82 9 Q-99 0-82-9Z"
        />
        <path id="wall" d="M-90.5 0V16Q-90.5 21-82 25 L-17 59 Q0 68 17 59 L82 25Q90.5 21 90.5 16V0Z" />
        <path id="filament" d="M-88 0 Q-88 4-79 9 L-16 42 Q0 50 16 42 L79 9 Q88 4 88 0" />
      </defs>
      <ellipse cx="128" cy="148" rx="119" ry="39" fill="url(#ground)" opacity=".7" />
      <g transform="translate(128 110)" className="plate">
        <use href="#wall" fill="url(#edge)" />
        <use href="#face" fill="url(#lid)" stroke="url(#bevel)" />
        <path d="M-68 25l14 7m4 2 3 1.5" stroke="#111216" strokeWidth="3" strokeLinecap="round" />
        <path d="M-68 25l14 7" stroke="#ff9246" strokeWidth="1.6" strokeLinecap="round" />
      </g>
      <g transform="translate(128 88)" className="plate">
        <use href="#filament" y="19" stroke="#ff6407" strokeWidth="10" filter="url(#shimmer)" opacity=".63" />
        <use href="#filament" y="19" stroke="url(#thread)" strokeWidth="5" />
        <use href="#wall" fill="url(#edge)" />
        <use href="#face" fill="url(#lid)" stroke="url(#bevel)" />
        {Array.from({ length: 10 }, (_, i) => (
          <path
            key={i}
            d="M0 0v6"
            stroke="#08090a"
            strokeWidth="2.5"
            strokeLinecap="round"
            transform={`translate(${28 + i * 5} ${42 - i * 2.6})`}
          />
        ))}
      </g>
      <g transform="translate(128 63)" className="plate">
        <use href="#filament" y="21" stroke="#ff6a0c" strokeWidth="13" filter="url(#shimmer)" opacity=".6" />
        <use href="#filament" y="21" stroke="url(#thread)" strokeWidth="7" />
        <use href="#wall" fill="url(#edge)" />
        <use href="#face" fill="url(#lid)" stroke="url(#bevel)" strokeWidth="1.6" />
        <use href="#face" transform="scale(.91)" stroke="#14151a" opacity=".55" />
        <use href="#face" transform="translate(0 1) scale(.91)" stroke="#fff" opacity=".09" />
        <g transform="matrix(1 .52 -1 .52 0 -24)">
          <use href="#nwk-symbol" width="46" height="46" color="#130c09" y="2" x="2" />
          <use href="#nwk-symbol" width="46" height="46" color="#ff8634" />
        </g>
      </g>
    </svg>
  )
})

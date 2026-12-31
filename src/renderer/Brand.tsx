import symbol from '../../assets/brand/icon.svg'
import lettering from '../../assets/brand/wordmark.svg'

// Both originals are black artwork on white artboards. Share two luminance
// masks across the window, including all virtualized assistant messages.
export function BrandDefs() {
  return (
    <svg aria-hidden width="0" height="0" style={{ position: 'absolute' }}>
      <defs>
        <mask id="symbol-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="2048" height="2048">
          <image href={symbol} width="2048" height="2048" style={{ filter: 'invert(1)' }} />
        </mask>
        <symbol id="nwk-symbol" viewBox="294 286 1468 1468">
          <rect width="2048" height="2048" fill="currentColor" mask="url(#symbol-mask)" />
        </symbol>
        <mask id="lettering-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="3072" height="1536">
          <image href={lettering} width="3072" height="1536" style={{ filter: 'invert(1)' }} />
        </mask>
      </defs>
    </svg>
  )
}

export function Brand({ size = 28 }: { size?: number }) {
  return (
    <svg aria-hidden className="brand" width={size} height={size}>
      <use href="#nwk-symbol" width="100%" height="100%" />
    </svg>
  )
}

export function Wordmark() {
  return (
    <strong className="wordmark" role="img" aria-label="NwkBox">
      <Brand />
      <svg aria-hidden viewBox="266 480 2540 576" className="lettering">
        <rect width="3072" height="1536" fill="currentColor" mask="url(#lettering-mask)" />
      </svg>
    </strong>
  )
}

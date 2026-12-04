/**
 * Decorative editorial line art: an arch, orbit rings and a laurel sprig,
 * drawn in hairline espresso with one muted-gold stroke. Purely decorative.
 */
export function FortisLineArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 400 440" className={`fortis-lineart ${className ?? ""}`} aria-hidden="true" fill="none" strokeLinecap="round">
      <g stroke="#382E25" strokeOpacity="0.16" strokeWidth="1">
        <path d="M80 440V200a120 120 0 0 1 240 0v240" />
        <path d="M110 440V205a90 90 0 0 1 180 0v235" />
        <circle cx="200" cy="200" r="168" />
        <line x1="0" y1="352" x2="400" y2="352" />
        <line x1="40" y1="372" x2="360" y2="372" strokeOpacity="0.6" />
      </g>
      <path className="draw" d="M200 32a168 168 0 0 1 168 168" stroke="#B79858" strokeWidth="1.4" />
      <g stroke="#382E25" strokeOpacity="0.38" strokeWidth="1.1">
        <path d="M200 300c-22-26-30-58-24-92" />
        {[0, 1, 2, 3, 4].map((i) => (
          <path key={i} d={`M${180 - i * 1.3} ${284 - i * 17}c-11-2-18-11-18-21 10 1 17 9 18 21z`} />
        ))}
        <path d="M200 300c22-26 30-58 24-92" />
        {[0, 1, 2, 3, 4].map((i) => (
          <path key={`r${i}`} d={`M${220 + i * 1.3} ${284 - i * 17}c11-2 18-11 18-21-10 1-17 9-18 21z`} />
        ))}
      </g>
      <circle cx="200" cy="168" r="3" fill="#B79858" />
      <circle cx="332" cy="96" r="2" fill="#382E25" fillOpacity="0.3" />
      <circle cx="62" cy="250" r="2" fill="#382E25" fillOpacity="0.3" />
    </svg>
  );
}

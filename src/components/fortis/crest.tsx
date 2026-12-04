/** FORTIS monogram: fine line laurel in espresso with a single gold accent. */
export function FortisCrest({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true" fill="none" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="24" cy="24" r="22.5" stroke="currentColor" strokeOpacity="0.22" />
      <path d="M15 35c-4.5-3.5-6.5-8.5-6-15" stroke="currentColor" strokeWidth="1.2" />
      <path d="M33 35c4.5-3.5 6.5-8.5 6-15" stroke="currentColor" strokeWidth="1.2" />
      {[0, 1, 2, 3].map((i) => (
        <g key={i} stroke="currentColor" strokeWidth="1.1">
          <path d={`M${12.5 - i * 0.7} ${32 - i * 4.2}c-2.6-.4-4-2.3-4.2-4.6 2.2.1 3.9 1.8 4.2 4.6z`} />
          <path d={`M${35.5 + i * 0.7} ${32 - i * 4.2}c2.6-.4 4-2.3 4.2-4.6-2.2.1-3.9 1.8-4.2 4.6z`} />
        </g>
      ))}
      <path d="M24 13.5l1.9 4 4.3.6-3.1 3 .7 4.3-3.8-2-3.8 2 .7-4.3-3.1-3 4.3-.6z" fill="#B79858" />
      <path d="M19 37.5h10" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

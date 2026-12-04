/** Lightweight loading placeholder shaped like the ballot. */
export function BallotSkeleton() {
  return (
    <div className="space-y-5 py-8" aria-busy="true" aria-label="Loading">
      <div className="h-3 w-40 rounded-full fortis-shimmer" />
      <div className="h-14 w-64 rounded-lg fortis-shimmer" />
      <div className="h-3 w-56 rounded-full fortis-shimmer" />
      <div className="fortis-panel h-36 p-5">
        <div className="h-full rounded-lg fortis-shimmer" />
      </div>
      {[0, 1].map((i) => (
        <div key={i} className="fortis-panel grid grid-cols-3 gap-2.5 p-3">
          {[0, 1, 2].map((j) => (
            <div key={j} className="aspect-[4/6] rounded-lg fortis-shimmer" />
          ))}
        </div>
      ))}
    </div>
  );
}

/** One colour of the flood map; `hatched` is yellow and white, as the map draws it. Also on paper. */
export function FloodSwatch({ color, hatched, className }: { color: string; hatched: boolean; className: string }) {
  return (
    <span
      aria-hidden="true"
      className={`shrink-0 rounded-sm ${className}`}
      style={{ background: hatched ? `repeating-linear-gradient(135deg, ${color} 0 3px, white 3px 6px)` : color }}
    />
  )
}

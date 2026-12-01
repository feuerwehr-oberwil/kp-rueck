import { cn } from '@/lib/utils'

const ENTER = 'Enter'
const ENTER_GLYPH = '↵'

/**
 * The ↵ of every Enter hint, in a cap or bare (the ⌘K rows). A cap never spells «Enter» – the
 * word read as a second word next to «Abbrechen» (Manuel, round 19, 27.11.2026) – and the arrow
 * is drawn larger than the letters beside it: at the cap's 12px it read as a speck (owner,
 * round 20, 29.11.2026). Screen readers hear «Enter».
 */
function EnterGlyph() {
  return (
    <>
      <span aria-hidden className="text-[1.4em] leading-none">{ENTER_GLYPH}</span>
      <span className="sr-only">{ENTER}</span>
    </>
  )
}

/** A cap's text with the key name «Enter», and every ↵ in it, drawn as `EnterGlyph`. */
function capContent(children: React.ReactNode): React.ReactNode {
  if (children === ENTER) return <EnterGlyph />
  if (typeof children !== 'string' || !children.includes(ENTER_GLYPH)) return children
  return children
    .split(ENTER_GLYPH)
    .flatMap((part, i) => (i === 0 ? [part] : [<EnterGlyph key={i} />, part]))
}

/**
 * A key cap. Pass the key's name or symbol: `<Kbd>S</Kbd>`, `<Kbd>Enter</Kbd>`, `<Kbd>Ctrl ↵</Kbd>`
 * – Enter and ↵ both render as `EnterGlyph`.
 */
function Kbd({ className, children, ...props }: React.ComponentProps<'kbd'>) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        'bg-muted w-fit text-muted-foreground pointer-events-none inline-flex h-5 min-w-5 items-center justify-center gap-1 rounded-sm px-1 font-sans text-xs font-medium select-none',
        "[&_svg:not([class*='size-'])]:size-3",
        '[[data-slot=tooltip-content]_&]:bg-background/20 [[data-slot=tooltip-content]_&]:text-background dark:[[data-slot=tooltip-content]_&]:bg-background/10',
        className,
      )}
      {...props}
    >
      {capContent(children)}
    </kbd>
  )
}

function KbdGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <kbd
      data-slot="kbd-group"
      className={cn('inline-flex items-center gap-1', className)}
      {...props}
    />
  )
}

export { EnterGlyph, Kbd, KbdGroup }

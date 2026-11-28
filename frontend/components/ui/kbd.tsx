import { cn } from '@/lib/utils'

/**
 * Keys a cap shows as their symbol, not their name: «Enter» spelled out on a cap read as a word
 * next to «Abbrechen», not as a key (Manuel, round 19, 27.11.2026). Screen readers still hear
 * the name.
 */
const KEY_GLYPHS = new Map([['Enter', '↵']])

/**
 * A key cap. Pass the key's name (`<Kbd>Enter</Kbd>`, `<Kbd>S</Kbd>`); a key in `KEY_GLYPHS`
 * renders as its symbol.
 */
function Kbd({ className, children, ...props }: React.ComponentProps<'kbd'>) {
  const glyph = typeof children === 'string' ? KEY_GLYPHS.get(children) : undefined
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
      {glyph ? (
        <>
          <span aria-hidden>{glyph}</span>
          <span className="sr-only">{children}</span>
        </>
      ) : (
        children
      )}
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

export { Kbd, KbdGroup }

'use client';

import { SearchEmptyState } from "@/components/ui/empty-state"
import { VersionLabel } from '@/components/version-label';
import { useState, useEffect, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { PageNavigation } from '@/components/page-navigation';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ScrollArea } from '@/components/ui/scroll-area';
import { LoadingStatus } from '@/components/ui/shell-loader';
import { SearchInput } from '@/components/ui/search-input'
import { MobileBottomNavigation } from "@/components/mobile-bottom-navigation"
import { useEvent } from '@/lib/contexts/event-context';
import { useAuth } from '@/lib/contexts/auth-context';
import { useIsMobile } from '@/components/ui/use-mobile';
import { ChevronDown } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';
import { getActiveLocale, DEFAULT_LOCALE } from '@/lib/i18n-messages';
import { helpHeadingId } from '@/lib/help-clips';
import { ConnectionNotice } from '@/components/connection-notice';
import { HelpClipLink } from '@/components/clip-links';

interface TocItem {
  id: string;
  text: string;
  level: number;
  search?: string;
}

// Extract plain text from React children (which may contain nested <mark>
// elements once search highlighting is applied) so heading ids stay stable.
function getNodeText(node: unknown): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(getNodeText).join('');
  if (typeof node === 'object' && 'props' in node) {
    const { props } = node as { props?: { children?: unknown } };
    return props ? getNodeText(props.children) : '';
  }
  return '';
}

// Minimal structural view of a hast node – `@types/hast` is not a direct
// dependency here, and the plugin only ever touches these four fields.
interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

// rehype plugin: wrap case-insensitive matches of `query` in <mark> elements,
// skipping code/pre so keyboard shortcuts and code stay untouched.
function rehypeHighlight(options: { query?: string }) {
  const query = (options?.query ?? '').toLowerCase();
  return (tree: HastNode) => {
    if (query.length < 2) return;

    const visit = (node: HastNode) => {
      if (!node.children || node.children.length === 0) return;
      if (node.tagName === 'code' || node.tagName === 'pre') return;

      const next: HastNode[] = [];
      for (const child of node.children) {
        if (child.type === 'text' && child.value?.toLowerCase().includes(query)) {
          const value: string = child.value;
          const lower = value.toLowerCase();
          let i = 0;
          let idx: number;
          while ((idx = lower.indexOf(query, i)) !== -1) {
            if (idx > i) next.push({ type: 'text', value: value.slice(i, idx) });
            next.push({
              type: 'element',
              tagName: 'mark',
              properties: {},
              children: [{ type: 'text', value: value.slice(idx, idx + query.length) }],
            });
            i = idx + query.length;
          }
          if (i < value.length) next.push({ type: 'text', value: value.slice(i) });
        } else {
          visit(child);
          next.push(child);
        }
      }
      node.children = next;
    };

    visit(tree);
  };
}

/** The chapters that match the search, one button each – the desktop's sidebar, and the phone's
 *  folded «Inhalt», where a row is a finger high. */
function ChapterList({
  chapters,
  active,
  query,
  onClearQuery,
  onPick,
}: {
  chapters: TocItem[];
  active: string;
  query: string;
  onClearQuery: () => void;
  onPick: (id: string) => void;
}) {
  if (chapters.length === 0) {
    return query.trim() ? <SearchEmptyState query={query} onClear={onClearQuery} /> : null;
  }
  return (
    <ul className="md:space-y-1">
      {chapters.map(({ id, text }) => (
        <li key={id}>
          <button
            onClick={() => onPick(id)}
            className={cn(
              "text-left w-full text-sm py-1 px-2 rounded transition-colors hover:bg-muted max-md:min-h-11",
              active === id
                ? "text-foreground font-medium bg-foreground/[0.09]"
                : "text-muted-foreground"
            )}
          >
            {text.replace(/`/g, '')}
          </button>
        </li>
      ))}
    </ul>
  );
}

export default function HelpPage() {
  const t = useTranslations('help.page');
  const { selectedEvent } = useEvent();
  const { isAuthenticated } = useAuth();
  const isMobile = useIsMobile();
  const [content, setContent] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [activeSection, setActiveSection] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  // The phone's folded chapter list.
  const [tocOpen, setTocOpen] = useState(false);

  // Load markdown content. The help text is translated by FILE convention, not
  // through the message catalogue: `index.md` is German (the source), and a
  // locale adds `index.<locale>.md` beside it. A locale without its own file
  // reads the German one, which mirrors how the catalogue falls back — a
  // half-translated app never shows an empty help page.
  useEffect(() => {
    const locale = getActiveLocale();
    const candidates =
      locale === DEFAULT_LOCALE
        ? ['/content/help/index.md']
        : [`/content/help/index.${locale}.md`, '/content/help/index.md'];

    let cancelled = false;
    const loadContent = async () => {
      setIsLoading(true);
      for (const url of candidates) {
        try {
          const response = await fetch(url);
          if (!response.ok) continue;
          const text = await response.text();
          if (!cancelled) {
            setContent(text);
            setIsLoading(false);
          }
          return;
        } catch (error) {
          console.error(`Failed to load help content from ${url}:`, error);
        }
      }
      if (!cancelled) {
        setContent(t('loadError'));
        setIsLoading(false);
      }
    };

    void loadContent();
    return () => {
      cancelled = true;
    };
  }, [t]);

  // Extract table of contents from markdown (h2 only), capturing each
  // section's body text so search can match content, not just headings.
  const tableOfContents = useMemo<TocItem[]>(() => {
    if (!content) return [];

    const headingRegex = /^(#{2})\s+(.+)$/gm;
    const toc: TocItem[] = [];
    const matches: { level: number; text: string; end: number; start: number }[] = [];
    let match;

    while ((match = headingRegex.exec(content)) !== null) {
      matches.push({
        level: match[1].length,
        text: match[2],
        start: match.index,
        end: headingRegex.lastIndex,
      });
    }

    matches.forEach((m, i) => {
      const bodyEnd = i + 1 < matches.length ? matches[i + 1].start : content.length;
      const body = content.slice(m.end, bodyEnd);
      const id = helpHeadingId(m.text);

      toc.push({ id, text: m.text, level: m.level, search: (m.text + ' ' + body).toLowerCase() });
    });

    return toc;
  }, [content]);

  // Filter the TOC by the search query (matches heading + section body text)
  const filteredToc = useMemo<TocItem[]>(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return tableOfContents;
    return tableOfContents.filter((item) => item.search?.includes(query));
  }, [tableOfContents, searchQuery]);

  // Track active section on scroll
  useEffect(() => {
    if (tableOfContents.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            setActiveSection(entry.target.id);
          }
        });
      },
      // The scrolling text, not the window: on a phone the open «Inhalt» pushes it down.
      {
        root: document.getElementById(tableOfContents[0].id)?.closest('[data-slot="scroll-area-viewport"]'),
        rootMargin: '-20% 0px -70% 0px',
      }
    );

    // Observe all headings
    tableOfContents.forEach(({ id }) => {
      const element = document.getElementById(id);
      if (element) {
        observer.observe(element);
      }
    });

    return () => observer.disconnect();
  }, [tableOfContents, isLoading]);

  const scrollToSection = (id: string) => {
    const element = document.getElementById(id);
    if (element) {
      element.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  // One object for the page's life: a new one per render mounts every heading again, also the one
  // a chapter is just scrolling to.
  const markdownComponents = useMemo<Components>(() => ({
    // Code blocks (for kbd styling)
    code: ({ className, children, ...props }) => {
      // A fenced block without a language has no className either — it is told apart by
      // its trailing newline. It used to become a <kbd> inside the <pre>.
      const isInline = !className && !String(children).endsWith('\n');
      if (isInline) {
        return (
          <kbd className="bg-muted border border-border px-1.5 py-0.5 rounded-sm text-sm font-mono" {...props}>
            {children}
          </kbd>
        );
      }
      return (
        <code className={className} {...props}>
          {children}
        </code>
      );
    },
    // Code blocks scroll sideways on their own instead of widening the page (there is no
    // typography plugin, so `prose` does not do this for us).
    pre: ({ children, ...props }) => (
      <pre className="my-4 overflow-x-auto rounded-md bg-muted p-3 font-mono text-sm leading-relaxed" {...props}>
        {children}
      </pre>
    ),
    // Tables
    table: ({ children, ...props }) => (
      <div className="overflow-x-auto my-6">
        <table className="min-w-full border-collapse border border-border rounded-lg" {...props}>
          {children}
        </table>
      </div>
    ),
    thead: ({ children, ...props }) => (
      <thead className="bg-muted/50" {...props}>
        {children}
      </thead>
    ),
    th: ({ children, ...props }) => (
      <th className="border border-border px-4 py-2 text-left font-semibold text-sm" {...props}>
        {children}
      </th>
    ),
    td: ({ children, ...props }) => (
      <td className="border border-border px-4 py-2 text-sm" {...props}>
        {children}
      </td>
    ),
    // Lists
    ul: ({ children, ...props }) => (
      <ul className="space-y-1 my-4 list-disc pl-6" {...props}>
        {children}
      </ul>
    ),
    ol: ({ children, ...props }) => (
      <ol className="space-y-1 my-4 list-decimal pl-6" {...props}>
        {children}
      </ol>
    ),
    li: ({ children, ...props }) => (
      <li className="leading-relaxed" {...props}>
        {children}
      </li>
    ),
    // Links
    a: ({ href, children, ...props }) => (
      <a
        href={href}
        className="font-medium text-foreground underline underline-offset-2 hover:decoration-2"
        {...props}
      >
        {children}
      </a>
    ),
    // Headings with IDs for navigation; a heading with a clip gets its «Video: …» line
    // right under it (lib/help-clips.ts).
    h1: ({ children, ...props }) => (
      <h1 className="text-3xl font-bold mt-8 mb-4 pb-2 border-b first:mt-0" {...props}>
        {children}
      </h1>
    ),
    h2: ({ children, ...props }) => {
      const id = helpHeadingId(getNodeText(children));
      return (
        <>
          <h2 id={id} className="text-2xl font-bold mt-8 mb-4 scroll-mt-20" {...props}>
            {children}
          </h2>
          <HelpClipLink headingId={id} />
        </>
      );
    },
    h3: ({ children, ...props }) => {
      const id = helpHeadingId(getNodeText(children));
      return (
        <>
          <h3 id={id} className="text-lg font-semibold mt-6 mb-2 scroll-mt-20" {...props}>
            {children}
          </h3>
          <HelpClipLink headingId={id} />
        </>
      );
    },
    // Paragraphs
    p: ({ children, ...props }) => (
      <p className="my-3 leading-relaxed text-foreground" {...props}>
        {children}
      </p>
    ),
    // Horizontal rule
    hr: ({ ...props }) => (
      <hr className="my-8 border-border" {...props} />
    ),
    // Strong/Bold
    strong: ({ children, ...props }) => (
      <strong className="font-semibold" {...props}>
        {children}
      </strong>
    ),
    // Search highlight
    mark: ({ children, ...props }) => (
      <mark className="bg-sel-wash text-foreground rounded px-0.5" {...props}>
        {children}
      </mark>
    ),
  }), []);

  return (
    <div className="h-full flex flex-col">
      {/* Header – no Ereignis pill on a phone: nothing here belongs to the open Ereignis
          (owner, sign-off 24.11.2026). */}
      <header data-page-head className="flex items-center justify-between gap-4 border-b border-border/50 bg-header px-4 md:px-6 demo:pl-16 py-2 min-h-14">
        <h1 className="min-w-0 truncate text-xl md:text-2xl font-bold tracking-tight">{t('title')}</h1>
        <ConnectionNotice />
        {/* `md:min-h-11`: the row of the navigation, which comes with the session. */}
        <div className="flex items-center gap-2 max-md:hidden md:gap-4 md:min-h-11 flex-shrink-0">
          {!isMobile && isAuthenticated && (
            <PageNavigation currentPage="help" hasSelectedEvent={!!selectedEvent} />
          )}
        </div>
      </header>

      {/* The phone has no sidebar: the same search stays above the text, the chapters are folded
          under it. A search opens them, because they are its result; picking one folds them. */}
      {isMobile && (
        <div className="shrink-0 border-b border-border/50 px-4 pt-2.5">
          <SearchInput
            value={searchQuery}
            onValueChange={(query) => {
              setSearchQuery(query);
              setTocOpen(query.trim() !== '');
            }}
            placeholder={t('searchPlaceholder')}
            aria-label={t('searchPlaceholder')}
            className="h-11"
          />
          <Collapsible open={tocOpen} onOpenChange={setTocOpen}>
            <CollapsibleTrigger className="flex min-h-11 w-full items-center gap-1.5 text-sm font-semibold">
              {t('toc')}{' '}
              {!isLoading && (
                <span className="font-normal text-muted-foreground">
                  {t('chapterCount', { count: filteredToc.length })}
                </span>
              )}
              <ChevronDown
                aria-hidden
                className={cn('ml-auto size-4 text-muted-foreground transition-transform', tocOpen && 'rotate-180')}
              />
            </CollapsibleTrigger>
            <CollapsibleContent className="-mx-2 max-h-[45dvh] overflow-y-auto overscroll-contain pb-2">
              <ChapterList
                chapters={filteredToc}
                active={activeSection}
                query={searchQuery}
                onClearQuery={() => {
                  setSearchQuery('');
                  setTocOpen(false);
                }}
                onPick={(id) => {
                  setTocOpen(false);
                  scrollToSection(id);
                }}
              />
            </CollapsibleContent>
          </Collapsible>
        </div>
      )}

      {/* Main Content with Sidebar */}
      <div className="flex-1 flex overflow-hidden">
        {/* Table of Contents Sidebar - hidden on mobile. There while the text loads, or the text
            would open across the whole page and move over for it. */}
        {!isMobile && (isLoading || tableOfContents.length > 0) && (
          <aside className="hidden w-60 border-r border-border/50 bg-card/30 flex-shrink-0 md:block">
            <ScrollArea className="h-full">
              <nav className="p-4">
                <SearchInput
                  containerClassName="mb-3"
                  size="sm"
                  value={searchQuery}
                  onValueChange={setSearchQuery}
                  placeholder={t('searchPlaceholder')}
                  aria-label={t('searchPlaceholder')}
                  className="h-8 text-sm"
                />
                <p className="text-xs font-semibold text-muted-foreground tracking-wider mb-3">
                  {t('toc')}
                </p>
                <ChapterList
                  chapters={filteredToc}
                  active={activeSection}
                  query={searchQuery}
                  onClearQuery={() => setSearchQuery('')}
                  onPick={scrollToSection}
                />
              </nav>
            </ScrollArea>
          </aside>
        )}

        {/* Main Content. `min-w-0`: a flex item may not shrink below its content by default,
            so one long code line made the column wider than the phone and the row's
            overflow-hidden cut every paragraph off at the right (overflow sweep, 03.10.). */}
        <ScrollArea className="min-w-0 flex-1">
          <div className="max-w-3xl mx-auto px-4 md:px-8 pt-6 pb-nav-reserve md:py-8">
            {isLoading ? (
              <div className="flex justify-center py-12">
                <LoadingStatus size="surface">{t('loading')}</LoadingStatus>
              </div>
            ) : (
              <div className="prose prose-slate dark:prose-invert max-w-none break-words">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  rehypePlugins={[[rehypeHighlight, { query: searchQuery.trim() }]]}
                  components={markdownComponents}
                >
                  {content}
                </ReactMarkdown>
              </div>
            )}
            {/* Which build this help belongs to — the same label as the user menu. */}
            <VersionLabel className="mt-10 border-t border-border/50 pt-4" />
          </div>
        </ScrollArea>
      </div>

      {/* Mobile Bottom Navigation */}
      {isMobile && <MobileBottomNavigation currentPage="help" hasSelectedEvent={!!selectedEvent} />}
    </div>
  );
}

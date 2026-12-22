// The house eslint plugin: where an owner correction becomes a check (AGENTS.md › «A correction
// becomes a check»). eslint.config.mjs registers it as `kp` and scopes each rule.
//
// Most rules here are WARNINGS that the per-rule ratchet holds (scripts/lint-ratchet.mjs ·
// eslint-ratchet.json): the existing count may only go down, a new occurrence fails `pnpm lint`.
// A rule that the code already meets everywhere is an error (eslint.config.mjs).
// Rule tests: scripts/eslint-kp.test.mjs.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const EFFECTS = new Set(["useEffect", "useLayoutEffect"]);
const TIMERS = new Set(["setTimeout", "setInterval", "requestAnimationFrame", "requestIdleCallback"]);
/** the hooks whose callback a hand-rolled server read sits in */
const READ_HOOKS = new Set(["useEffect", "useLayoutEffect", "useCallback", "usePolling"]);
/** an `apiClient` method that reads */
const READ_METHOD = /^(get|list|fetch)[A-Z]/;
/** the hooks that hold a server answer: `useQuery`, `useThingQuery` (a `useSuspense…Query` always has one) */
const QUERY_HOOK = /^use(?!Suspense)\w*Query$/;
/** what a query says about itself – reading one of these means the file knows «not yet» from «none» */
const ANSWERED = new Set([
  "isPending", "isLoading", "isInitialLoading", "isFetching", "isSuccess", "isFetched", "isFetchedAfterMount", "isPlaceholderData", "status",
]);
/** `window.setTimeout(…)`: the globals a timer is reached through (React namespaces come from imports) */
const GLOBALS = new Set(["window", "globalThis", "self"]);
/** attributes and props that a user reads or a screen reader speaks */
const COPY_ATTRS = new Set(["aria-label", "aria-description", "title", "placeholder", "alt", "label", "sub", "hint"]);
/** two letters in a row, any script: «OK» counts, «›» or «12» does not */
const WORDS = /\p{L}{2,}/u;
/** elements whose own text is a token, the same in every language: code and key caps */
const TOKEN_ELEMENTS = new Set(["code", "kbd", "Kbd"]);
/** the product's name is never translated */
const BRAND = /KP Rück/gu;
const DIRECTIVE = /^\s*eslint-disable(?:-next-line|-line)?(?=\s|$)/;
/** ESLint's own separator between a directive's rules and its reason */
const REASON = /\s-{2,}\s/u;

/**
 * The names a call to one of `names` can take in this file: the bare names, a local alias from
 * `import { useEffect as x } from 'react'`, and `React.` / `import * as R` namespaces.
 */
function reactBindings(program, names) {
  const direct = new Set(names);
  const namespaces = new Set(["React"]);
  for (const node of program.body) {
    if (node.type !== "ImportDeclaration" || node.source.value !== "react") continue;
    for (const s of node.specifiers) {
      const imported = s.type === "ImportSpecifier" ? s.imported.name : "default"; // `* as R` counts as default
      if (names.has(imported)) direct.add(s.local.name);
      else if (imported === "default") namespaces.add(s.local.name); // `React`, `* as R`, `{ default as R }`
    }
  }
  return { direct, namespaces };
}

/** a rule that reports every call to one of `names`; with `react`, the names come from the file's react imports */
const callRule = (names, message, { react }) => ({
  meta: { type: "suggestion", schema: [], messages: { call: message } },
  create: (context) => {
    let direct = names;
    let owners = GLOBALS;
    return {
      Program(program) {
        if (!react) return;
        ({ direct, namespaces: owners } = reactBindings(program, names));
      },
      CallExpression(node) {
        const c = node.callee;
        const name =
          c.type === "Identifier" && direct.has(c.name)
            ? c.name
            : c.type === "MemberExpression" &&
                !c.computed &&
                c.object.type === "Identifier" &&
                owners.has(c.object.name) &&
                c.property.type === "Identifier" &&
                names.has(c.property.name)
              ? c.property.name
              : undefined;
        if (name) context.report({ node: c, messageId: "call", data: { name } });
      },
    };
  },
});

/** the string pieces an expression renders: a literal, a template's text and interpolations, either branch of `?:`, the right of `&&`, both sides of `||` / `??` */
function rendered(e) {
  if (!e) return [];
  if (e.type === "Literal") return typeof e.value === "string" ? [{ node: e, text: e.value }] : [];
  if (e.type === "TemplateLiteral")
    return [...e.quasis.map((q) => ({ node: e, text: q.value.cooked ?? "" })), ...e.expressions.flatMap(rendered)];
  if (e.type === "ConditionalExpression") return [...rendered(e.consequent), ...rendered(e.alternate)];
  if (e.type === "LogicalExpression")
    return e.operator === "&&" ? rendered(e.right) : [...rendered(e.left), ...rendered(e.right)];
  return [];
}

const isEmptyList = (e) => e?.type === "ArrayExpression" && e.elements.length === 0;
/** `x ?? []` / `x || []` around `node` */
const fallsBackToEmpty = (node) =>
  node.parent.type === "LogicalExpression" && node.parent.operator !== "&&" && node.parent.left === node && isEmptyList(node.parent.right);
/** `!x`, `x === …`, `x && …`, `x ? …`: the code asks whether there is a value */
const isAsked = (node) => {
  const p = node.parent;
  if (p.type === "UnaryExpression") return p.operator === "!";
  if (p.type === "BinaryExpression") return /^[!=]==?$/.test(p.operator);
  if (p.type === "LogicalExpression") return p.operator === "&&" && p.left === node;
  return (p.type === "ConditionalExpression" || p.type === "IfStatement") && p.test === node;
};
const propName = (node) => (node.computed || node.key?.type !== "Identifier" ? undefined : node.key.name);

/** @type {import('eslint').ESLint.Plugin} */
export default {
  // An ESLint cache keys on the config, where a plugin is its name and version: the content hash
  // makes an edited rule re-lint every file instead of reusing stale results.
  meta: {
    name: "kp",
    version: createHash("sha256").update(readFileSync(new URL(import.meta.url))).digest("hex").slice(0, 12),
  },
  rules: {
    // A raw effect needs nuance to get right, and agents copy the ones they see. Product code
    // reaches effects through named hooks in lib/hooks, where each one is tested once.
    "no-raw-effect": callRule(
      EFFECTS,
      "{{name}} in product code: use a named hook from lib/hooks, or write one there with a test.",
      { react: true },
    ),

    // A raw timer usually patches over an ordering or layout problem instead of fixing it.
    "no-raw-timer": callRule(
      TIMERS,
      "{{name}} in product code: fix the ordering it waits for, or use a helper from lib/.",
      { react: false },
    ),

    // A server read is a query (lib/query, docs/FRONTEND.md › «Server reads»): the cache keys it
    // by what it reads, so a late answer never lands on another Einsatz, and the socket bridge
    // refreshes it. A read in an effect, a useCallback or a usePolling callback rebuilds that by
    // hand. Reports `apiClient.get…/list…/fetch…(…)` inside such a callback.
    "no-effect-read": {
      meta: {
        type: "suggestion",
        schema: [],
        messages: { read: "apiClient.{{name}} in a {{hook}} callback: read it with useQuery (lib/query, docs/FRONTEND.md › «Server reads»)." },
      },
      create: (context) => ({
        CallExpression(node) {
          const c = node.callee;
          if (c.type !== "MemberExpression" || c.computed || c.object.type !== "Identifier" || c.object.name !== "apiClient") return;
          if (c.property.type !== "Identifier" || !READ_METHOD.test(c.property.name)) return;
          for (const fn of context.sourceCode.getAncestors(node)) {
            const call = fn.parent;
            if (!/Function/.test(fn.type) || call?.type !== "CallExpression" || !call.arguments.includes(fn)) continue;
            const hook = call.callee.type === "Identifier" ? call.callee.name : call.callee.type === "MemberExpression" ? call.callee.property.name : undefined;
            if (!READ_HOOKS.has(hook)) continue;
            context.report({ node: c, messageId: "read", data: { name: c.property.name, hook } });
            return;
          }
        },
      }),
    },

    // «Not known yet» is not «none»: a query's data that falls back to `[]` draws «Keine …» (or a
    // small list that then grows) until the answer is in. Most jumps of the layout-shift round of
    // 22.12.2026 came from this. Reports `data = []` and `data ?? []` on a query of the same file
    // when nothing there asks the query whether it has answered (`isPending`, `isSuccess`, `!data`).
    "no-empty-before-loaded": {
      meta: {
        type: "suggestion",
        schema: [],
        messages: {
          empty: "This query's data falls back to [] and nothing here asks whether it has answered: «not loaded» looks like «none». Read isPending (or keep undefined) and say LoadingStatus – docs/FRONTEND.md › Loading states.",
        },
      },
      create: (context) => ({
        VariableDeclarator(node) {
          const call = node.init;
          if (call?.type !== "CallExpression" || call.callee.type !== "Identifier" || !QUERY_HOOK.test(call.callee.name)) return;
          const refs = (name) =>
            context.sourceCode.getDeclaredVariables(node).find((v) => v.name === name)?.references
              .filter((r) => r.isRead()).map((r) => r.identifier) ?? [];
          const empties = [];
          const readData = (use) => {
            if (fallsBackToEmpty(use)) empties.push(use.parent.right);
            return isAsked(use);
          };
          if (node.id.type === "ObjectPattern") {
            for (const p of node.id.properties) {
              if (p.type !== "Property" || ANSWERED.has(propName(p))) return; // `...rest` may carry it
              if (propName(p) !== "data") continue;
              const target = p.value.type === "AssignmentPattern" ? p.value.left : p.value;
              if (p.value.type === "AssignmentPattern" && isEmptyList(p.value.right)) {
                empties.push(p.value.right);
                continue; // `!data` asks nothing here: the default is always there
              }
              if (target.type === "Identifier" && refs(target.name).map(readData).includes(true)) return;
            }
          } else if (node.id.type === "Identifier") {
            for (const use of refs(node.id.name)) {
              const m = use.parent;
              // handed on whole: what the other side asks is not visible from here
              if (m.type !== "MemberExpression" || m.object !== use || m.computed) return;
              if (ANSWERED.has(m.property.name)) return;
              if (m.property.name === "data" && readData(m)) return;
            }
          }
          for (const e of empties) context.report({ node: e, messageId: "empty" });
        },
      }),
    },

    // Words on a screen come from the catalogue: messages/de.json through useTranslations, with
    // fr/it as overlays (docs/FRONTEND.md › i18n). Text written into JSX is never translated.
    // Not copy: the text directly inside `<code>`, `<kbd>` or `<Kbd>` (a placeholder, a variable
    // name, a key cap) and the product's name. An attribute of such an element still counts.
    "no-literal-copy": {
      meta: {
        type: "suggestion",
        schema: [],
        messages: { literal: "Text on a screen comes from messages/de.json via useTranslations – docs/FRONTEND.md › i18n." },
      },
      create: (context) => {
        // one report per literal (both branches of a `?:` count), one per template
        const reportWords = (pieces) => {
          const copy = pieces.filter((p) => WORDS.test(p.text.replace(BRAND, "")));
          for (const node of new Set(copy.map((p) => p.node))) {
            context.report({ node, messageId: "literal" });
          }
        };
        const inToken = ({ parent }) =>
          parent.type === "JSXElement" &&
          parent.openingElement.name.type === "JSXIdentifier" &&
          TOKEN_ELEMENTS.has(parent.openingElement.name.name);
        return {
          JSXText(node) {
            if (!inToken(node)) reportWords([{ node, text: node.value }]);
          },
          "JSXElement > JSXExpressionContainer, JSXFragment > JSXExpressionContainer"(node) {
            if (!inToken(node)) reportWords(rendered(node.expression));
          },
          JSXAttribute(node) {
            const name = node.name.type === "JSXIdentifier" ? node.name.name : undefined;
            const v = node.value;
            if (!name || !COPY_ATTRS.has(name) || !v) return;
            reportWords(
              v.type === "Literal" ? rendered(v) : v.type === "JSXExpressionContainer" ? rendered(v.expression) : [],
            );
          },
        };
      },
    },

    // A disable is an escape hatch; its reason is the one place a reviewer learns why the rule
    // is wrong here. Written after the rule list: `// eslint-disable-next-line rule -- why`.
    "disable-reason": {
      meta: {
        type: "suggestion",
        schema: [],
        messages: { bare: "Say why after `--`: `eslint-disable… <rule> -- <reason>`." },
      },
      create: (context) => ({
        Program() {
          for (const c of context.sourceCode.getAllComments()) {
            if (!DIRECTIVE.test(c.value)) continue;
            const [, ...rest] = c.value.split(REASON);
            if (!rest.join(" ").replace(/^-+/, "").trim()) context.report({ loc: c.loc, messageId: "bare" });
          }
        },
      }),
    },
  },
};

import { SEVERITY } from './protocol.ts';
import type { CompletionItem, Diagnostic } from './protocol.ts';
import { isRecord } from './settings.ts';
import { createLineStarts, positionAt } from './text.ts';

export interface Rule {
  id: string;
  aliases: string[];
  description: string;
  category: string | undefined;
  fixable: boolean;
  typeAware: boolean;
  deprecated: boolean;
  docsUrl: string | undefined;
}

export interface RuleKey {
  name: string;
  start: number;
  end: number;
}

export interface CompletionContext {
  kind: 'rule' | 'severity';
  start: number;
  end: number;
  quoted: boolean;
}

const RULE_TABLES = new Set(['lint.rules', 'lint.overrides.rules']);
const INLINE_OWNERS = new Set(['lint', 'lint.overrides']);
const BARE_KEY = /^[\w-]+$/;
const KEY_TEXT = /^"?[\w@/.-]*$/;
const SEVERITY_TEXT = /^"?[a-z]*$/;
const SEVERITY_VALUES = ['error', 'warn', 'off'];

export function buildRulesArgs(): string[] {
  return ['lint', '--no-script', '--rules', '--format', 'json'];
}

export function parseRules(stdout: string): Map<string, Rule> {
  const rules = new Map<string, Rule>();
  let parsed: unknown;

  try {
    parsed = JSON.parse(stdout);
  } catch {
    return rules;
  }

  if (!Array.isArray(parsed)) {
    return rules;
  }

  for (const value of parsed) {
    if (!isRecord(value) || typeof value['id'] !== 'string') {
      continue;
    }

    const aliases = Array.isArray(value['aliases'])
      ? value['aliases'].filter((alias): alias is string => typeof alias === 'string')
      : [];

    const rule: Rule = {
      id: value['id'],
      aliases,
      description: typeof value['description'] === 'string' ? value['description'] : '',
      category: typeof value['category'] === 'string' ? value['category'] : undefined,
      fixable: typeof value['fix'] === 'string' && value['fix'] !== 'none',
      typeAware: value['type_aware'] === true,
      deprecated: value['deprecated'] === true,
      docsUrl: typeof value['docs_url'] === 'string' ? value['docs_url'] : undefined,
    };

    for (const name of [rule.id, ...aliases]) {
      if (!rules.has(name)) {
        rules.set(name, rule);
      }
    }
  }

  return rules;
}

export function findRuleKeys(text: string): RuleKey[] {
  const keys: RuleKey[] = [];
  let table: string[] = [];
  let index = 0;

  while (index < text.length) {
    index = skipBlank(text, index);

    if (index >= text.length) {
      break;
    }

    if (text[index] === '[') {
      const end = lineEnd(text, index);

      table = readHeader(text.slice(index, end));
      index = end;

      continue;
    }

    const key = readKeyPath(text, index);

    index = key === undefined ? index : skipSpaces(text, key.end);

    if (key === undefined || text[index] !== '=') {
      index = lineEnd(text, index);

      continue;
    }

    index = skipSpaces(text, index + 1);

    const path = [...table, ...key.parts.map((part) => part.name)];
    const last = key.parts.at(-1);

    if (last !== undefined && RULE_TABLES.has(path.slice(0, -1).join('.'))) {
      keys.push({ name: last.name, start: last.start, end: last.end });
    }

    if (text[index] === '{' && RULE_TABLES.has(path.join('.'))) {
      index = readInlineRules(text, index, keys);
    } else {
      index = skipValue(text, index);
    }
  }

  return keys;
}

export function findCompletionContext(text: string, offset: number): CompletionContext | undefined {
  const lineStart = offset === 0 ? 0 : text.lastIndexOf('\n', offset - 1) + 1;
  const newline = text.indexOf('\n', offset);
  const lineStop = newline === -1 ? text.length : newline;
  const before = text.slice(lineStart, offset);

  if (before.includes('#')) {
    return undefined;
  }

  const header = findHeader(text, lineStart);
  let segmentStart: number | undefined;
  const inline = /\brules\s*=\s*\{([^}]*)$/.exec(before);

  if (inline !== null && INLINE_OWNERS.has(header.name)) {
    const inside = inline[1] ?? '';

    segmentStart = offset - inside.length + afterLastSeparator(inside);
  } else if (RULE_TABLES.has(header.name) && depthBetween(text, header.end, lineStart) === 0) {
    segmentStart = lineStart;
  }

  if (segmentStart === undefined) {
    return undefined;
  }

  const segment = text.slice(segmentStart, offset);
  const equals = segment.indexOf('=');
  const typed = equals === -1 ? segment.trimStart() : segment.slice(equals + 1).trimStart();
  const kind = equals === -1 ? 'rule' : 'severity';

  if (!(kind === 'rule' ? KEY_TEXT : SEVERITY_TEXT).test(typed)) {
    return undefined;
  }

  const quoted = typed.startsWith('"');
  let end = offset;

  while (end < lineStop && /[\w@/.-]/.test(text[end] ?? '')) {
    end += 1;
  }

  if (quoted && text[end] === '"') {
    end += 1;
  }

  return { kind, start: offset - typed.length, end, quoted };
}

export function buildCompletions(
  context: CompletionContext,
  rules: Map<string, Rule>,
  text: string,
  offset: number,
): CompletionItem[] {
  const starts = createLineStarts(text);
  const range = { start: positionAt(starts, context.start), end: positionAt(starts, context.end) };

  if (context.kind === 'severity') {
    return SEVERITY_VALUES.map((severity, index) => ({
      label: severity,
      kind: 12,
      sortText: String(index),
      filterText: context.quoted ? `"${severity}` : severity,
      textEdit: { range, newText: `"${severity}"` },
    }));
  }

  const typed = text.slice(context.start, offset).replace(/^"/, '').toLowerCase();
  const items: [Rule, string][] = [];

  for (const rule of new Set(rules.values())) {
    const name = [rule.id, ...rule.aliases].find((candidate) =>
      candidate.toLowerCase().startsWith(typed),
    );

    if (name !== undefined) {
      items.push([rule, name]);
    }
  }

  return items.map(([rule, name]) => {
    const item: CompletionItem = {
      label: name,
      kind: 10,
      detail: rule.description,
      documentation: { kind: 'markdown', value: formatRuleDocs(rule) },
      sortText: `${rule.deprecated ? 1 : 0}${name}`,
      filterText: context.quoted ? `"${name}` : name,
      textEdit: { range, newText: BARE_KEY.test(name) ? name : JSON.stringify(name) },
    };

    if (rule.deprecated) {
      item.tags = [1];
    }

    return item;
  });
}

export function findRuleAt(text: string, offset: number): RuleKey | undefined {
  return findRuleKeys(text).find((key) => key.start <= offset && offset <= key.end);
}

export function formatRuleDocs(rule: Rule): string {
  const facts = [
    ...(rule.category === undefined ? [] : [`Category: ${rule.category}.`]),
    ...(rule.fixable ? ['Fixable.'] : []),
    ...(rule.typeAware ? ['Needs type information.'] : []),
    ...(rule.deprecated ? ['Deprecated.'] : []),
  ];

  return [
    `**${rule.id}**`,
    rule.description,
    facts.join(' '),
    rule.docsUrl === undefined ? '' : `[Documentation](${rule.docsUrl})`,
  ]
    .filter((part) => part !== '')
    .join('\n\n');
}

export function buildBunfigDiagnostics(text: string, rules: Map<string, Rule>): Diagnostic[] {
  const starts = createLineStarts(text);

  return findRuleKeys(text).flatMap((key) => {
    const rule = rules.get(key.name);

    if (rule?.deprecated !== true) {
      return [];
    }

    return [
      {
        range: { start: positionAt(starts, key.start), end: positionAt(starts, key.end) },
        severity: SEVERITY.warning,
        source: 'bun lint',
        message: `${key.name} is deprecated.`,
        tags: [2],
      },
    ];
  });
}

interface KeyPart {
  name: string;
  start: number;
  end: number;
}

function readKeyPath(text: string, start: number): { parts: KeyPart[]; end: number } | undefined {
  const parts: KeyPart[] = [];
  let index = start;

  for (;;) {
    index = skipSpaces(text, index);

    const part = readKeyPart(text, index);

    if (part === undefined) {
      return undefined;
    }

    parts.push(part);
    index = skipSpaces(text, part.end);

    if (text[index] !== '.') {
      return { parts, end: part.end };
    }

    index += 1;
  }
}

function readKeyPart(text: string, start: number): KeyPart | undefined {
  const quote = text[start];

  if (quote === '"' || quote === "'") {
    const end = skipString(text, start);

    if (text[end - 1] !== quote || end - start < 2) {
      return undefined;
    }

    const raw = text.slice(start, end);
    let name = raw.slice(1, -1);

    if (quote === '"') {
      try {
        const parsed: unknown = JSON.parse(raw);

        if (typeof parsed === 'string') {
          name = parsed;
        }
      } catch {
        return undefined;
      }
    }

    return { name, start, end };
  }

  let end = start;

  while (end < text.length && /[\w-]/.test(text[end] ?? '')) {
    end += 1;
  }

  return end > start ? { name: text.slice(start, end), start, end } : undefined;
}

function readInlineRules(text: string, open: number, keys: RuleKey[]): number {
  let index = open + 1;

  for (;;) {
    index = skipBlank(text, index);

    if (index >= text.length) {
      return index;
    }

    if (text[index] === '}') {
      return index + 1;
    }

    const key = readKeyPath(text, index);

    index = key === undefined ? index : skipSpaces(text, key.end);

    if (key === undefined || text[index] !== '=') {
      return skipValue(text, open);
    }

    const last = key.parts.at(-1);

    if (last !== undefined && key.parts.length === 1) {
      keys.push({ name: last.name, start: last.start, end: last.end });
    }

    index = skipBlank(text, skipValue(text, skipSpaces(text, index + 1)));

    if (text[index] === ',') {
      index += 1;
    } else if (text[index] === '}') {
      return index + 1;
    } else {
      return skipValue(text, open);
    }
  }
}

function skipValue(text: string, start: number): number {
  const first = text[start];

  if (first === '"' || first === "'") {
    return skipString(text, start);
  }

  if (first === '[' || first === '{') {
    let depth = 0;
    let index = start;

    while (index < text.length) {
      const char = text[index];

      if (char === '"' || char === "'") {
        index = skipString(text, index);

        continue;
      }

      if (char === '#') {
        index = lineEnd(text, index);

        continue;
      }

      if (char === '[' || char === '{') {
        depth += 1;
      }

      if (char === ']' || char === '}') {
        depth -= 1;
      }

      index += 1;

      if (depth === 0) {
        return index;
      }
    }

    return index;
  }

  let index = start;

  while (index < text.length && !/[\n#,}\]]/.test(text[index] ?? '')) {
    index += 1;
  }

  return index;
}

function skipString(text: string, start: number): number {
  const quote = text[start] ?? '"';
  const triple = text.startsWith(quote.repeat(3), start);

  if (triple) {
    const close = text.indexOf(quote.repeat(3), start + 3);

    return close === -1 ? text.length : close + 3;
  }

  let index = start + 1;

  while (index < text.length && text[index] !== quote && text[index] !== '\n') {
    index += quote === '"' && text[index] === '\\' ? 2 : 1;
  }

  return Math.min(index + 1, text.length);
}

function skipBlank(text: string, start: number): number {
  let index = start;

  while (index < text.length) {
    const char = text[index];

    if (char === '#') {
      index = lineEnd(text, index);
    } else if (char === ' ' || char === '\t' || char === '\n' || char === '\r') {
      index += 1;
    } else {
      break;
    }
  }

  return index;
}

function skipSpaces(text: string, start: number): number {
  let index = start;

  while (text[index] === ' ' || text[index] === '\t') {
    index += 1;
  }

  return index;
}

function lineEnd(text: string, start: number): number {
  const newline = text.indexOf('\n', start);

  return newline === -1 ? text.length : newline;
}

function readHeader(line: string): string[] {
  const inner = /^\[\[?([^\]]*)\]/.exec(line.trim())?.[1] ?? '';

  return inner
    .split('.')
    .map((part) => part.trim().replaceAll(/^["']|["']$/g, ''))
    .filter((part) => part !== '');
}

function findHeader(text: string, before: number): { name: string; end: number } {
  let lineStart = before;

  while (lineStart > 0) {
    const previous = lineStart < 2 ? 0 : text.lastIndexOf('\n', lineStart - 2) + 1;
    const line = text.slice(previous, lineStart);

    if (/^\s*\[/.test(line)) {
      return { name: readHeader(line).join('.'), end: lineStart };
    }

    lineStart = previous;
  }

  return { name: '', end: 0 };
}

function depthBetween(text: string, start: number, stop: number): number {
  let depth = 0;
  let index = start;

  while (index < stop) {
    const char = text[index];

    if (char === '"' || char === "'") {
      index = skipString(text, index);

      continue;
    }

    if (char === '#') {
      index = lineEnd(text, index);

      continue;
    }

    if (char === '[' || char === '{') {
      depth += 1;
    }

    if (char === ']' || char === '}') {
      depth -= 1;
    }

    index += 1;
  }

  return depth;
}

function afterLastSeparator(inside: string): number {
  let depth = 0;
  let after = 0;
  let index = 0;

  while (index < inside.length) {
    const char = inside[index];

    if (char === '"' || char === "'") {
      index = skipString(inside, index);

      continue;
    }

    if (char === '[' || char === '{') {
      depth += 1;
    }

    if (char === ']' || char === '}') {
      depth -= 1;
    }

    if (char === ',' && depth === 0) {
      after = index + 1;
    }

    index += 1;
  }

  return after;
}

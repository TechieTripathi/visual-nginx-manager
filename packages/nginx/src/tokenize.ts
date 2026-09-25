/**
 * Nginx config tokenizer that records the exact source span of every token.
 *
 * We never re-serialize a file from tokens. Edits splice new text into the original
 * string at token spans, so every byte outside an edit is preserved by construction.
 */

export type TokenType = 'word' | 'string' | 'lbrace' | 'rbrace' | 'semicolon' | 'comment' | 'raw';

export interface Token {
  type: TokenType;
  /** Unescaped value for strings; source text for everything else. */
  value: string;
  /** Offset of the first character (string index into the file text). */
  start: number;
  /** Offset just after the last character. */
  end: number;
  /** 1-based line of `start`. */
  line: number;
}

export class ParseError extends Error {
  constructor(
    message: string,
    public readonly file: string,
    public readonly line: number,
  ) {
    super(`${file}:${line}: ${message}`);
    this.name = 'ParseError';
  }
}

const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f' || c === '\v' || c === '﻿';
const isDelimiter = (c: string) => isSpace(c) || c === ';' || c === '{' || c === '}';

const STRING_ESCAPES: Record<string, string> = { '"': '"', "'": "'", '\\': '\\', t: '\t', r: '\r', n: '\n' };

/** Directives whose block body is foreign code (Lua) and must be kept as one opaque token. */
export const isRawBlockDirective = (name: string) => name.endsWith('_by_lua_block');

export function tokenize(text: string, file = '<input>'): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  // Name of the directive in the current statement, used to detect raw (Lua) blocks.
  let statementName: string | null = null;

  const advance = (to: number) => {
    for (let k = i; k < to; k++) if (text[k] === '\n') line++;
    i = to;
  };

  while (i < text.length) {
    const c = text[i]!;

    if (isSpace(c)) {
      advance(i + 1);
      continue;
    }

    const start = i;
    const startLine = line;

    if (c === '#') {
      let j = i;
      while (j < text.length && text[j] !== '\n') j++;
      tokens.push({ type: 'comment', value: text.slice(i, j), start, end: j, line: startLine });
      advance(j);
      continue;
    }

    if (c === ';' || c === '}') {
      tokens.push({ type: c === ';' ? 'semicolon' : 'rbrace', value: c, start, end: i + 1, line: startLine });
      advance(i + 1);
      statementName = null;
      continue;
    }

    if (c === '{') {
      tokens.push({ type: 'lbrace', value: c, start, end: i + 1, line: startLine });
      advance(i + 1);
      if (statementName && isRawBlockDirective(statementName)) {
        const bodyEnd = scanRawBlock(text, i, file, startLine);
        tokens.push({ type: 'raw', value: text.slice(i, bodyEnd), start: i, end: bodyEnd, line });
        advance(bodyEnd);
        tokens.push({ type: 'rbrace', value: '}', start: i, end: i + 1, line });
        advance(i + 1);
      }
      statementName = null;
      continue;
    }

    if (c === '"' || c === "'") {
      let j = i + 1;
      let value = '';
      while (j < text.length && text[j] !== c) {
        if (text[j] === '\\' && j + 1 < text.length) {
          const next = text[j + 1]!;
          value += STRING_ESCAPES[next] ?? '\\' + next;
          j += 2;
        } else {
          value += text[j];
          j++;
        }
      }
      if (j >= text.length) throw new ParseError('unterminated quoted string', file, startLine);
      tokens.push({ type: 'string', value, start, end: j + 1, line: startLine });
      advance(j + 1);
      statementName ??= value;
      continue;
    }

    // Unquoted word: runs until whitespace or ; { }. `${var}` and backslash escapes stay inside the word.
    let j = i;
    while (j < text.length && !isDelimiter(text[j]!)) {
      if (text[j] === '\\' && j + 1 < text.length) {
        j += 2;
      } else if (text[j] === '$' && text[j + 1] === '{') {
        const close = text.indexOf('}', j + 2);
        if (close === -1) throw new ParseError('unterminated ${variable}', file, startLine);
        j = close + 1;
      } else {
        j++;
      }
    }
    const word = text.slice(i, j);
    tokens.push({ type: 'word', value: word, start, end: j, line: startLine });
    advance(j);
    statementName ??= word;
  }

  return tokens;
}

/**
 * Finds the `}` that closes a Lua block body starting at `from` (just after `{`).
 * Skips Lua strings, long brackets and comments so braces inside them don't count.
 */
function scanRawBlock(text: string, from: number, file: string, line: number): number {
  let depth = 0;
  let j = from;
  while (j < text.length) {
    const c = text[j]!;
    if (c === '-' && text[j + 1] === '-') {
      const long = matchLongBracket(text, j + 2);
      if (long) {
        j = long;
        continue;
      }
      while (j < text.length && text[j] !== '\n') j++;
      continue;
    }
    if (c === '[') {
      const long = matchLongBracket(text, j);
      if (long) {
        j = long;
        continue;
      }
    }
    if (c === '"' || c === "'") {
      j++;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      j++;
      continue;
    }
    if (c === '{') depth++;
    if (c === '}') {
      if (depth === 0) return j;
      depth--;
    }
    j++;
  }
  throw new ParseError('unterminated *_by_lua_block', file, line);
}

/** If a Lua long bracket `[[`, `[==[` … starts at `at`, returns the offset after its closing bracket. */
function matchLongBracket(text: string, at: number): number | null {
  const m = /^\[(=*)\[/.exec(text.slice(at, at + 64));
  if (!m) return null;
  const close = ']' + m[1] + ']';
  const end = text.indexOf(close, at + m[0].length);
  return end === -1 ? text.length : end + close.length;
}

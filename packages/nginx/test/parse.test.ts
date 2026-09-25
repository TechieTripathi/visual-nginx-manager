import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { directives, parse, ParseError, tokenize } from '../src/index.js';

describe('tokenize', () => {
  it('records exact spans for words, strings, comments and punctuation', () => {
    const text = 'server_name "a b.com" c.com; # trailing\n';
    const toks = tokenize(text);
    expect(toks.map((t) => t.type)).toEqual(['word', 'string', 'word', 'semicolon', 'comment']);
    for (const t of toks) expect(text.slice(t.start, t.end)).toBe(t.type === 'string' ? '"a b.com"' : t.value);
    expect(toks[1]!.value).toBe('a b.com');
  });

  it('unescapes quoted strings and keeps ${var} and escapes inside words', () => {
    const toks = tokenize(`add_header X "say \\"hi\\"" ; set $a \${b}c\\;d;`);
    expect(toks[2]!.value).toBe('say "hi"');
    expect(toks.find((t) => t.value === '${b}c\\;d')).toBeTruthy();
  });

  it('keeps a Lua block body as one opaque token, even with braces in strings and comments', () => {
    const text = 'content_by_lua_block {\n  local t = { a = "}" } -- }\n  ngx.say([[ } ]])\n}\nnext 1;';
    const toks = tokenize(text);
    const raw = toks.find((t) => t.type === 'raw')!;
    expect(raw.value).toContain('ngx.say');
    expect(toks.at(-2)!.value).toBe('1');
  });

  it('handles CRLF and a UTF-8 BOM', () => {
    const toks = tokenize('﻿listen 80;\r\n# ü comment\r\nroot /x;\r\n');
    expect(toks.filter((t) => t.type === 'word').map((t) => t.value)).toEqual(['listen', '80', 'root', '/x']);
    expect(toks.find((t) => t.value === 'root')!.line).toBe(3);
  });
});

describe('parse', () => {
  it('builds nested blocks with line ranges and brace offsets', () => {
    const text = 'http {\n  server {\n    listen 80;\n  }\n}\n';
    const f = parse(text, 't.conf');
    const http = directives(f.nodes)[0]!;
    const server = directives(http.block)[0]!;
    expect(server.line).toBe(2);
    expect(server.endLine).toBe(4);
    expect(text[server.blockOpen!]).toBe('{');
    expect(text[server.blockClose!]).toBe('}');
    expect(text.slice(server.start, server.end)).toBe('server {\n    listen 80;\n  }');
  });

  it.each([
    ['server {\n listen 80;\n', 'never closed', 1],
    ['listen 80;\n}\n', 'unexpected "}"', 2],
    ['server {\n listen 80\n}\n', 'missing ";"', 3],
    ['root "/var/www\n', 'unterminated', 1],
  ])('reports broken config %j with file and line', (text, message, line) => {
    try {
      parse(text, '/etc/nginx/x.conf');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ParseError);
      expect((e as ParseError).message).toContain(message);
      expect((e as ParseError).line).toBe(line);
      expect((e as ParseError).file).toBe('/etc/nginx/x.conf');
    }
  });

  it('never throws anything but ParseError on arbitrary input', () => {
    fc.assert(
      fc.property(fc.string({ unit: fc.constantFrom('a', ' ', '\n', ';', '{', '}', '"', "'", '#', '$', '\\', 'x') }), (s) => {
        try {
          parse(s, 'fuzz.conf');
        } catch (e) {
          if (!(e instanceof ParseError)) throw e;
        }
      }),
      { numRuns: 2000 },
    );
  });
});

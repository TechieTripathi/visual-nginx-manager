import { ParseError, tokenize, type Token } from './tokenize.js';

export interface CommentNode {
  kind: 'comment';
  text: string;
  start: number;
  end: number;
  line: number;
}

export interface Directive {
  kind: 'directive';
  name: string;
  /** Argument values (quotes removed, escapes resolved). */
  args: string[];
  nameToken: Token;
  argTokens: Token[];
  /** Span from the directive name to just after its `;` or closing `}`. */
  start: number;
  end: number;
  line: number;
  endLine: number;
  /** Children, for block directives (`server { … }`). */
  block?: Node[];
  /** Offset of the opening `{` and of the closing `}`. */
  blockOpen?: number;
  blockClose?: number;
  /** Opaque body of a `*_by_lua_block`. */
  raw?: string;
}

export type Node = Directive | CommentNode;

export interface ParsedFile {
  path: string;
  text: string;
  nodes: Node[];
}

interface Frame {
  owner: Directive | null;
  children: Node[];
}

/** Parses one file. Throws ParseError (with file and line) on malformed input, never anything else. */
export function parse(text: string, path: string): ParsedFile {
  const tokens = tokenize(text, path);
  const root: Frame = { owner: null, children: [] };
  const stack: Frame[] = [root];
  let pending: Token[] = [];

  const top = () => stack[stack.length - 1]!;

  for (const tok of tokens) {
    switch (tok.type) {
      case 'comment':
        // A comment in the middle of a statement (`listen 80 # x\n;`) is legal; it stays in the text but not the tree.
        if (pending.length === 0) top().children.push({ kind: 'comment', text: tok.value, start: tok.start, end: tok.end, line: tok.line });
        break;

      case 'word':
      case 'string':
        pending.push(tok);
        break;

      case 'semicolon': {
        const [name, ...args] = pending;
        if (!name) throw new ParseError('unexpected ";"', path, tok.line);
        top().children.push(makeDirective(name, args, tok.end, tok.line));
        pending = [];
        break;
      }

      case 'lbrace': {
        const [name, ...args] = pending;
        if (!name) throw new ParseError('unexpected "{"', path, tok.line);
        const directive = makeDirective(name, args, -1, tok.line);
        directive.block = [];
        directive.blockOpen = tok.start;
        top().children.push(directive);
        stack.push({ owner: directive, children: directive.block });
        pending = [];
        break;
      }

      case 'raw': {
        const owner = top().owner;
        if (owner) owner.raw = tok.value;
        break;
      }

      case 'rbrace': {
        if (pending.length > 0) throw new ParseError(`unexpected "}" (missing ";" after "${pending[0]!.value}")`, path, tok.line);
        const frame = stack.pop();
        if (!frame || !frame.owner) throw new ParseError('unexpected "}"', path, tok.line);
        frame.owner.blockClose = tok.start;
        frame.owner.end = tok.end;
        frame.owner.endLine = tok.line;
        break;
      }
    }
  }

  if (pending.length > 0) throw new ParseError(`unexpected end of file, expecting ";" or "}" after "${pending[0]!.value}"`, path, pending[0]!.line);
  if (stack.length > 1) {
    const open = top().owner!;
    throw new ParseError(`unexpected end of file: "${open.name}" block opened here is never closed`, path, open.line);
  }

  return { path, text, nodes: root.children };
}

function makeDirective(name: Token, args: Token[], end: number, endLine: number): Directive {
  return {
    kind: 'directive',
    name: name.value,
    args: args.map((a) => a.value),
    nameToken: name,
    argTokens: args,
    start: name.start,
    end,
    line: name.line,
    endLine,
  };
}

/** Iterates directives (not comments) of a node list. */
export function directives(nodes: Node[] | undefined): Directive[] {
  return (nodes ?? []).filter((n): n is Directive => n.kind === 'directive');
}

/** Whitespace from the start of the line containing `offset` up to the first non-blank character. */
export function lineIndent(text: string, offset: number): string {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const m = /^[ \t]*/.exec(text.slice(lineStart));
  return m ? m[0] : '';
}

/** Line ending style of a file. */
export function newlineOf(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

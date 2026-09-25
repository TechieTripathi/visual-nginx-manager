/**
 * Edit primitives shared by every planner. Edits are byte splices into the original files (G1);
 * nodes that come from shared snippets or files VNM can't safely rewrite are refused (G2).
 */
import type { ENode } from './config.js';
import { applyEdits, ChangeRefused, type Analysis, type Edit, type FileChange } from './changes.js';
import { lineIndent, newlineOf } from './parse.js';
import { own, type Scope } from './scope.js';

/**
 * Formats one directive argument safely. Plain tokens are written as-is; anything with spaces,
 * quotes or braces is double-quoted. Newlines, `;` outside quotes, NUL and leading `#` are refused
 * so no value can ever inject extra configuration.
 */
export function arg(value: string): string {
  if (/[\r\n\0]/.test(value)) throw new ChangeRefused('Values cannot contain line breaks.');
  if (value === '') return '""';
  if (/^[A-Za-z0-9._:/$@=+,~%^*&!?|[\]()<>-]+$/.test(value) && !value.startsWith('#')) return value;
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export const args = (values: string[]) => values.map(arg).join(' ');

const nextLine = (text: string, offset: number) => {
  const i = text.indexOf('\n', offset);
  return i === -1 ? text.length : i + 1;
};

/** The indentation unit used in a file ("    ", "  " or a tab). */
export function indentUnit(text: string): string {
  const m = /\n([ \t]+)\S/.exec(text);
  if (!m) return '    ';
  return m[1]!.startsWith('\t') ? '\t' : m[1]!.length >= 4 ? '    ' : m[1]!;
}

/** Collects edits across files and turns them into FileChanges. */
export class EditSet {
  private edits = new Map<string, Edit[]>();
  private created: FileChange[] = [];

  constructor(private readonly a: Analysis) {}

  private file(path: string) {
    const f = this.a.config.files.get(path);
    if (!f) throw new ChangeRefused(`${path} is not among the discovered files. Refresh discovery and try again.`);
    if (!f.utf8) throw new ChangeRefused(`${path} is not valid UTF-8, so VNM does not edit it.`);
    return f;
  }

  private push(path: string, e: Edit) {
    this.file(path);
    const list = this.edits.get(path) ?? [];
    list.push(e);
    this.edits.set(path, list);
  }

  /** File that holds a scope's own block (the main file for the main context). */
  fileOf(scope: Scope): string {
    return scope.node?.file ?? this.a.config.mainPath;
  }

  /** Indentation for directives directly inside `scope`. */
  childIndent(scope: Scope): string {
    const path = this.fileOf(scope);
    const text = this.file(path).text;
    const first = scope.directives.find((c) => c.file === path);
    if (first) return lineIndent(text, first.d.start);
    if (!scope.node) return '';
    return lineIndent(text, scope.node.d.start) + indentUnit(text);
  }

  unit(scope: Scope): string {
    return indentUnit(this.file(this.fileOf(scope)).text);
  }

  /** Where new settings go in a block: after its last simple directive before any nested block. */
  private insertionPoint(scope: Scope): number {
    const path = this.fileOf(scope);
    const text = this.file(path).text;
    const mine = scope.directives.filter((c) => c.file === path);
    const firstBlock = mine.find((c) => c.d.block !== undefined);
    const simple = mine.filter((c) => c.d.block === undefined && (!firstBlock || c.d.start < firstBlock.d.start));
    const anchor = simple.at(-1);
    if (anchor) return nextLine(text, anchor.d.end);
    if (scope.node) return nextLine(text, scope.node.d.blockOpen!);
    return 0;
  }

  /**
   * Sets `name` in `scope`: replaces the scope's own directive if it has one, otherwise adds an
   * override (outer values keep applying everywhere else).
   */
  setDirective(scope: Scope, name: string, values: string[]): this {
    const mine = own(scope, name);
    const path = this.fileOf(scope);
    if (mine.length) {
      const d = mine[0]!;
      if (d.file !== path) {
        throw new ChangeRefused(`"${name}" is set in the shared file ${d.file}, which other sites may use. Change it there (Advanced mode) or remove it from that file first.`);
      }
      const first = d.d.argTokens[0];
      const last = d.d.argTokens.at(-1);
      if (first && last) this.push(path, { start: first.start, end: last.end, text: args(values) });
      else this.push(path, { start: d.d.nameToken.end, end: d.d.nameToken.end, text: ' ' + args(values) });
      for (const extra of mine.slice(1)) this.removeNode(extra);
      return this;
    }
    const nl = newlineOf(this.file(path).text);
    const at = this.insertionPoint(scope);
    this.push(path, { start: at, end: at, text: `${this.childIndent(scope)}${name} ${args(values)};${nl}` });
    return this;
  }

  /** Adds `name values;` even if the directive already exists (array directives like add_header). */
  addDirective(scope: Scope, name: string, values: string[]): this {
    const path = this.fileOf(scope);
    const nl = newlineOf(this.file(path).text);
    const at = this.insertionPoint(scope);
    this.push(path, { start: at, end: at, text: `${this.childIndent(scope)}${name} ${args(values)};${nl}` });
    return this;
  }

  /** Removes a directive (with its own line when it stands alone). Refuses nodes from other files. */
  removeNode(n: ENode, scopeFile?: string): this {
    if (scopeFile && n.file !== scopeFile) throw new ChangeRefused(`That setting comes from the shared file ${n.file}; VNM won't remove it from here.`);
    const text = this.file(n.file).text;
    let start = n.d.start;
    let end = n.d.end;
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const lineEnd = nextLine(text, end);
    if (/^[ \t]*$/.test(text.slice(lineStart, start)) && /^[ \t]*(#[^\n]*)?\r?\n?$/.test(text.slice(end, lineEnd))) {
      start = lineStart;
      end = lineEnd;
    }
    this.push(n.file, { start, end, text: '' });
    return this;
  }

  /** Removes the scope's own occurrences of `name` (a no-op if it has none). */
  removeDirective(scope: Scope, name: string): this {
    for (const d of own(scope, name)) this.removeNode(d, this.fileOf(scope));
    return this;
  }

  /**
   * Inserts a block (or several lines) at the end of `scope`, before its closing brace. `lines` use
   * 4-space steps for nesting; they are re-indented to match the file.
   */
  insertLines(scope: Scope, lines: string[], where: 'end' | 'settings' = 'end'): this {
    const path = this.fileOf(scope);
    const text = this.file(path).text;
    const nl = newlineOf(text);
    const ind = this.childIndent(scope);
    const unit = this.unit(scope);
    const body = lines.map((l) => (l === '' ? '' : ind + l.replace(/^((?: {4})*)/, (m) => unit.repeat(m.length / 4)))).join(nl) + nl;
    let at: number;
    let prefix = '';
    if (where === 'settings') at = this.insertionPoint(scope);
    else if (!scope.node) {
      at = text.length;
      prefix = text.endsWith('\n') || text === '' ? '' : nl;
    } else {
      const close = scope.node.d.blockClose!;
      const lineStart = text.lastIndexOf('\n', close - 1) + 1;
      if (/^[ \t]*$/.test(text.slice(lineStart, close))) at = lineStart;
      else {
        at = close;
        prefix = nl;
      }
    }
    this.push(path, { start: at, end: at, text: prefix + body });
    return this;
  }

  /** Replaces a whole node's text (e.g. rewriting an upstream block). */
  replaceNode(n: ENode, text: string): this {
    this.push(n.file, { start: n.d.start, end: n.d.end, text });
    return this;
  }

  createFile(path: string, text: string, symlink?: { link: string; target: string }): this {
    this.created.push({ path, before: null, after: text, ...(symlink ? { symlink } : {}) });
    return this;
  }

  get empty(): boolean {
    return this.edits.size === 0 && this.created.length === 0;
  }

  toChanges(): FileChange[] {
    const out: FileChange[] = [];
    for (const [path, list] of this.edits) {
      const f = this.file(path);
      out.push({ path: f.realPath, before: f.text, after: applyEdits(f.text, list) });
    }
    return [...out, ...this.created];
  }
}

import { parse, directives, type Directive, type ParsedFile } from './parse.js';
import { ParseError } from './tokenize.js';
import { dirname, globToRegExp, hasGlob, resolve } from './paths.js';

export interface ConfigFileInput {
  /** Path as Nginx sees it (e.g. /etc/nginx/sites-enabled/api.conf). */
  path: string;
  text: string;
  /** Target of the path if it is a symlink (e.g. /etc/nginx/sites-available/api.conf). */
  realPath?: string;
  /** False when the bytes are not valid UTF-8: the file is shown but never edited. */
  utf8?: boolean;
}

export interface ConfigInput {
  /** Main config, from `nginx -V --conf-path` (usually /etc/nginx/nginx.conf). */
  mainPath: string;
  /** Every file listed by `nginx -T`, plus candidate disabled files (e.g. all of sites-available/). */
  files: ConfigFileInput[];
}

export interface ConfigFile {
  path: string;
  realPath: string;
  text: string;
  utf8: boolean;
  parsed?: ParsedFile;
  error?: { message: string; line: number };
}

/** A directive after include expansion, tagged with the file it really lives in. */
export interface ENode {
  d: Directive;
  file: string;
  children: ENode[];
  /** Set when the directive was pulled in by an `include` (position of the nearest such include). */
  viaInclude?: { file: string; line: number; pattern: string };
}

export interface IncludeInfo {
  pattern: string;
  resolvedPattern: string;
  file: string;
  line: number;
  /** Name of the enclosing block (`http`, `server`, `location` …) or `main`. */
  context: string;
  matched: string[];
}

export interface ParsedConfig {
  mainPath: string;
  prefix: string;
  files: Map<string, ConfigFile>;
  /** Top-level nodes of the main file with includes expanded. */
  tree: ENode[];
  includes: IncludeInfo[];
  /** Paths reached from the main file through includes. */
  loaded: Set<string>;
  errors: { file: string; line: number; message: string }[];
}

const MAX_INCLUDE_DEPTH = 16;

export function parseConfig(input: ConfigInput): ParsedConfig {
  const prefix = dirname(input.mainPath);
  const files = new Map<string, ConfigFile>();
  const errors: ParsedConfig['errors'] = [];

  for (const f of input.files) {
    const cf: ConfigFile = { path: f.path, realPath: f.realPath ?? f.path, text: f.text, utf8: f.utf8 ?? true };
    try {
      cf.parsed = parse(f.text, f.path);
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      cf.error = { message: e.message, line: e.line };
      // A link and its target hold the same bytes: report the problem once, under the path Nginx loads.
      const twin = errors.findIndex((x) => files.get(x.file)?.realPath === cf.realPath && x.line === e.line);
      const entry = { file: f.path, line: e.line, message: e.message };
      if (twin === -1) errors.push(entry);
      else if (f.realPath && f.realPath !== f.path) errors[twin] = entry;
    }
    files.set(f.path, cf);
  }

  const includes: IncludeInfo[] = [];
  const loaded = new Set<string>();
  const allPaths = [...files.keys()].sort();

  const expand = (nodes: Directive[], file: string, context: string, depth: number, via?: ENode['viaInclude']): ENode[] => {
    const out: ENode[] = [];
    for (const d of nodes) {
      if (d.name === 'include' && d.args[0] !== undefined && !d.block) {
        const pattern = d.args[0];
        const resolvedPattern = resolve(prefix, pattern);
        const matched = hasGlob(resolvedPattern)
          ? allPaths.filter((p) => globToRegExp(resolvedPattern).test(p))
          : allPaths.filter((p) => p === resolvedPattern);
        includes.push({ pattern, resolvedPattern, file, line: d.line, context, matched });
        if (depth >= MAX_INCLUDE_DEPTH) continue;
        for (const p of matched) {
          const target = files.get(p);
          if (!target?.parsed) continue;
          loaded.add(p);
          const tag = { file, line: d.line, pattern }; // nearest include wins
          out.push(...expand(directives(target.parsed.nodes), p, context, depth + 1, tag));
        }
        continue;
      }
      const node: ENode = { d, file, children: [], ...(via ? { viaInclude: via } : {}) };
      if (d.block) node.children = expand(directives(d.block), file, d.name, depth, via);
      out.push(node);
    }
    return out;
  };

  const main = files.get(input.mainPath);
  let tree: ENode[] = [];
  if (main?.parsed) {
    loaded.add(input.mainPath);
    tree = expand(directives(main.parsed.nodes), input.mainPath, 'main', 0);
  }

  return { mainPath: input.mainPath, prefix, files, tree, includes, loaded, errors };
}

/**
 * Nodes of a file parsed on its own (no includes expanded), as ENodes. Used for disabled sites,
 * which Nginx does not load.
 */
export function standaloneNodes(file: ConfigFile): ENode[] {
  const wrap = (d: Directive): ENode => ({ d, file: file.path, children: directives(d.block).map(wrap) });
  return file.parsed ? directives(file.parsed.nodes).map(wrap) : [];
}

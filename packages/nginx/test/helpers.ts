import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { analyze, type ConfigFileInput } from '../src/index.js';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const read = (p: string) => readFileSync(here(p), 'utf8');

export const ENABLED = ['api.lab.test.conf', 'app.lab.test.conf', 'static.lab.test.conf', 'redirect.lab.test.conf'];

/**
 * The lab server's /etc/nginx as discovery would see it: files loaded by `nginx -T`
 * (sites-enabled symlinks reported under sites-enabled/) plus every file in sites-available/.
 */
export function labFiles(overrides: Record<string, string> = {}): ConfigFileInput[] {
  const files: ConfigFileInput[] = [
    { path: '/etc/nginx/nginx.conf', text: read('./fixtures/nginx.conf') },
    { path: '/etc/nginx/mime.types', text: 'types {\n    text/html html;\n}\n' },
    { path: '/etc/nginx/snippets/proxy-headers.conf', text: read('../../../lab/nginx/snippets/proxy-headers.conf') },
  ];
  for (const name of readdirSync(here('../../../lab/nginx/sites-available/'))) {
    const real = `/etc/nginx/sites-available/${name}`;
    const text = overrides[real] ?? read(`../../../lab/nginx/sites-available/${name}`);
    files.push({ path: real, text });
    if (ENABLED.includes(name)) files.push({ path: `/etc/nginx/sites-enabled/${name}`, realPath: real, text });
  }
  return files;
}

export function labAnalysis(overrides: Record<string, string> = {}) {
  return analyze({ mainPath: '/etc/nginx/nginx.conf', files: labFiles(overrides) });
}

import { describe, expect, it } from 'vitest';
import { analyze, compileFormat, COMBINED, lineParser, logFormats, logSources, parseErrorLine, type ConfigFileInput } from '../src/index.js';

const MAIN = '/etc/nginx/nginx.conf';
const a = analyze({
  mainPath: MAIN,
  files: [
    {
      path: MAIN,
      text: `error_log /var/log/nginx/error.log warn;
http {
    log_format timed '$remote_addr [$time_local] "$request" $status $request_time "$host"';
    access_log /var/log/nginx/access.log;
    server { listen 80; server_name inherits.example.com; }
    server {
        listen 80;
        server_name own.example.com;
        access_log logs/own.log timed;
        access_log /var/log/nginx/own.json.log buffer=32k;
        error_log /var/log/nginx/own.error.log;
        location /quiet/ { access_log off; }
    }
}
`,
    } as ConfigFileInput,
  ],
});

describe('log sources', () => {
  const sources = logSources(a, '/usr/share/nginx');
  const site = (name: string) => a.model.websites.find((w) => w.name === name)!.id;

  it('finds server-wide and per-site logs, with inheritance and formats', () => {
    const http = sources.find((s) => s.path === '/var/log/nginx/access.log')!;
    expect(http).toMatchObject({ kind: 'access', global: true, format: 'combined' });
    expect(http.websites).toEqual([site('inherits.example.com')]);
    expect(sources.find((s) => s.path === '/usr/share/nginx/logs/own.log')).toMatchObject({ format: 'timed', websites: [site('own.example.com')] });
    expect(sources.find((s) => s.path === '/var/log/nginx/own.json.log')!.format).toBe('combined');
    expect(sources.find((s) => s.path === '/var/log/nginx/error.log')).toMatchObject({ kind: 'error', global: true });
    expect(sources.find((s) => s.path === '/var/log/nginx/own.error.log')!.websites).toEqual([site('own.example.com')]);
    expect(sources.some((s) => s.path.endsWith('off'))).toBe(false);
  });

  it('reads log_format definitions', () => {
    expect(logFormats(a).timed).toBe('$remote_addr [$time_local] "$request" $status $request_time "$host"');
    expect(logFormats(a).combined).toBe(COMBINED);
  });
});

describe('line parsers', () => {
  it('parses the combined format', () => {
    const p = compileFormat(COMBINED)!('203.0.113.9 - - [25/Sep/2026:12:31:02 +0530] "GET /api/users?x=1 HTTP/1.1" 200 512 "https://ref.example/" "curl/8.5"');
    expect(p).toMatchObject({ ip: '203.0.113.9', method: 'GET', path: '/api/users?x=1', status: 200, bytes: 512, referer: 'https://ref.example/', userAgent: 'curl/8.5', time: '2026-09-25T07:01:02.000Z' });
  });

  it('parses a custom format and falls back to raw text for anything else', () => {
    const parse = lineParser({ kind: 'access', format: 'timed' }, logFormats(a));
    expect(parse('10.0.0.1 [25/Sep/2026:10:00:00 +0000] "POST /login HTTP/2.0" 401 0.004 "own.example.com"')).toMatchObject({ method: 'POST', status: 401, host: 'own.example.com' });
    expect(parse('garbage line')).toEqual({ raw: 'garbage line' });
    expect(lineParser({ kind: 'access', format: 'unknown' }, {})('x')).toEqual({ raw: 'x' });
  });

  it('parses error-log lines', () => {
    const e = parseErrorLine('2026/09/25 12:31:02 [error] 1234#1234: *56 connect() failed (111: Connection refused) while connecting to upstream, client: 198.51.100.7, server: api.example.com, request: "GET /v1 HTTP/1.1", upstream: "http://127.0.0.1:3000/v1"');
    expect(e).toMatchObject({ level: 'error', ip: '198.51.100.7', host: 'api.example.com', method: 'GET', path: '/v1', time: '2026-09-25T12:31:02' });
    expect(parseErrorLine('not an error line')).toEqual({ raw: 'not an error line' });
  });
});

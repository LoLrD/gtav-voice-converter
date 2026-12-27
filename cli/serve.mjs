import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const HOST = '127.0.0.1';
const port = Number(process.argv[2] ?? 8931);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm',
  '.md': 'text/plain; charset=utf-8',
};

createServer(async (request, response) => {
  const { pathname } = new URL(request.url, `http://${HOST}`);
  const path = normalize(join(ROOT, decodeURIComponent(pathname.endsWith('/') ? `${pathname}index.html` : pathname)));
  const found = path.startsWith(ROOT) && !path.includes(`${sep}.`) ? await stat(path).catch(() => null) : null;
  if (!found?.isFile()) {
    response.writeHead(404).end('not found');
    return;
  }
  response.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'text/plain; charset=utf-8', 'Content-Length': found.size, 'Cache-Control': 'no-cache' });
  createReadStream(path).pipe(response);
}).listen(port, HOST, () => console.log(`http://localhost:${port}/`));

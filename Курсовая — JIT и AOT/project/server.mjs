// Локальный HTTP-сервис. Статика доступна по фиксированным маршрутам.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { InputError, parse, SOURCE_LIMIT } from './language.mjs';
import { linearize, optimize, PASSES, printIR } from './pipeline.mjs';
import { emitWasm } from './wasm.mjs';
import { buildNative } from './native.mjs';

const files = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css']
};
const LIMIT = 65536;
const isI32 = value => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
const duration = start => Number((performance.now() - start).toFixed(3));

function validate(data) {
  if (!data || !['jit', 'aot'].includes(data.mode)) throw new InputError('MODE', 'Выберите JIT или AOT.');
  if (typeof data.source !== 'string' || Buffer.byteLength(data.source) > SOURCE_LIMIT || !data.source.trim()) {
    throw new InputError('SOURCE', 'Введите программу размером до 8192 байт.');
  }
  if (!Array.isArray(data.passes) || !data.passes.every(pass => PASSES.includes(pass)) ||
      new Set(data.passes).size !== data.passes.length) {
    throw new InputError('PASSES', 'Передайте уникальные идентификаторы проходов.');
  }
  if (data.mode === 'jit' && (!isI32(data.x) || !isI32(data.y))) {
    throw new InputError('ARGUMENTS', 'x и y должны быть целыми числами в диапазоне i32.');
  }
}

export async function compile(data) {
  validate(data);
  const started = performance.now();
  const original = parse(data.source);
  const { program, trace } = optimize(original, data.passes);
  const before = linearize(original);
  const after = linearize(program);
  const response = {
    mode: data.mode, trace,
    before: { count: before.length, ir: printIR(before, original.names) },
    after: { count: after.length, ir: printIR(after, program.names) }
  };
  if (data.mode === 'jit') {
    const bytes = emitWasm(after, program.names.length - 2);
    const module = await WebAssembly.compile(bytes);
    const instance = await WebAssembly.instantiate(module);
    response.compileMs = duration(started);
    const startRun = performance.now();
    response.value = instance.exports.run(data.x, data.y);
    response.runMs = duration(startRun);
    response.wasmBytes = bytes.length;
  } else {
    response.artifact = await buildNative(after);
    response.compileMs = duration(started);
  }
  return response;
}

function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function readJson(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    req.resume();
    throw new InputError('MEDIA_TYPE', 'Ожидается Content-Type: application/json.', 415);
  }
  let size = 0;
  let overflow = false;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    overflow ||= size > LIMIT;
    if (!overflow) chunks.push(chunk);
  }
  if (overflow) throw new InputError('BODY_LIMIT', 'Запрос превышает 65536 байт.', 413);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new InputError('JSON', 'Тело запроса должно содержать корректный JSON в UTF-8.');
  }
}

export function createApp() {
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'POST' && path === '/api/compile') {
        return send(res, 200, await compile(await readJson(req)));
      }
      if (req.method === 'GET' && Object.hasOwn(files, path)) {
        const [name, type] = files[path];
        const bytes = await readFile(new URL('./public/' + name, import.meta.url));
        res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
        return res.end(bytes);
      }
      if (path === '/api/compile') {
        res.setHeader('Allow', 'POST');
        return send(res, 405, { error: { code: 'METHOD', message: 'Используйте POST.' } });
      }
      send(res, 404, { error: { code: 'NOT_FOUND', message: 'Маршрут не найден.' } });
    } catch (error) {
      if (error instanceof InputError) {
        const { code, message, line, column, status } = error;
        return send(res, status, { error: { code, message, line, column } });
      }
      console.error(error);
      send(res, 500, { error: { code: 'INTERNAL', message: 'Внутренняя ошибка сервера.' } });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 3000);
  const app = createApp();
  app.listen(port, '127.0.0.1', () => console.log('CalcIR: http://127.0.0.1:' + app.address().port));
}

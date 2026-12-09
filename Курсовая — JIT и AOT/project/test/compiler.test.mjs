// Автономные, HTTP- и сквозные испытания обоих режимов.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { compile, createApp } from '../server.mjs';

const exec = promisify(execFile);
const source = [
  'let unused = y * 9;',
  'let offset = 2 * (3 + 4);',
  'let result = (x + 0) * 1 + offset;',
  'return result;'
].join('\n');
const options = { mode: 'jit', x: 5, y: 8, passes: [], source };
const all = ['fold', 'identity', 'dead'];

test('JIT: все восемь комбинаций проходов сохраняют результат', async () => {
  for (let mask = 0; mask < 8; mask++) {
    const passes = all.filter((_, bit) => mask & (1 << bit));
    const result = await compile({ ...options, passes });
    assert.equal(result.value, 19);
    assert.equal(result.before.count, 19);
    assert.equal(result.trace.length, passes.length);
  }
  const optimized = await compile({ ...options, passes: all });
  assert.equal(optimized.after.count, 7);
  assert.deepEqual(optimized.trace.map(item => item.after), [15, 11, 7]);
});

test('JIT: приоритет, ассоциативность и минимальный литерал', async () => {
  for (const [source, expected] of [
    ['return 2 + 3 * 4;', 14], ['return (2 + 3) * 4;', 20],
    ['return 9 - 3 - 1;', 5], ['return -2147483648;', -2147483648]
  ]) {
    assert.equal((await compile({ ...options, source })).value, expected);
  }
});

test('JIT: переполнение и транзитивная достижимость определений', async () => {
  for (const passes of [[], all]) {
    assert.equal((await compile({ ...options, x: 2147483647, source: 'return x + 1;', passes })).value, -2147483648);
  }
  const output = await compile({
    ...options, source: 'let a = x + 2; let b = a * 3; let c = y; return b;', passes: all
  });
  assert.equal(output.value, 21);
  assert.match(output.after.ir, /local.set \$a/);
  assert.doesNotMatch(output.after.ir, /\$c/);
});

test('JIT: диагностика синтаксиса и граничных значений', async () => {
  for (const source of ['return 2147483648;', 'return x', 'let x = 1; return x;', 'return x / y;']) {
    await assert.rejects(compile({ ...options, source }), { code: 'SYNTAX' });
  }
  await assert.rejects(compile({ ...options, source: 'return missing;' }), { code: 'SYNTAX', line: 1, column: 8 });
  await assert.rejects(compile({ ...options, source: ' '.repeat(8193) }), { code: 'SOURCE' });
  await assert.rejects(compile({ ...options, x: 2147483648 }), { code: 'ARGUMENTS' });
  await assert.rejects(compile({ ...options, passes: ['fold', 'fold'] }), { code: 'PASSES' });
  await assert.rejects(compile({ ...options, source: 'return ' + '('.repeat(42) + '1' + ')'.repeat(42) + ';' }), { code: 'SYNTAX' });
  await assert.rejects(compile({ ...options, source: 'return ' + 'x+'.repeat(200) + '1;' }), { code: 'LIMIT' });
});

test('HTTP: графический интерфейс, JSON, диагностика и допустимый метод', async () => {
  const app = createApp().listen(0, '127.0.0.1');
  await once(app, 'listening');
  try {
    const url = 'http://127.0.0.1:' + app.address().port;
    const post = (body, media = 'application/json') => fetch(url + '/api/compile', {
      method: 'POST', headers: { 'Content-Type': media }, body
    });
    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Лаборатория компиляции/);
    const success = await post(JSON.stringify({ ...options, passes: all }));
    assert.equal(success.status, 200);
    assert.equal((await success.json()).value, 19);
    const invalid = await post(JSON.stringify({ ...options, source: 'return missing;' }));
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.column, 8);
    assert.equal((await post('{')).status, 400);
    assert.equal((await post('{}', 'text/plain')).status, 415);
    assert.equal((await post(' '.repeat(65537))).status, 413);
    assert.equal((await fetch(url + '/api/compile')).status, 405);
    assert.equal((await fetch(url + '/absent')).status, 404);
  } finally {
    await new Promise(resolve => app.close(resolve));
  }
});

test('AOT: артефакт запускается отдельно и совпадает с JIT', { timeout: 100000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'calcir-test-'));
  try {
    const result = await compile({ ...options, mode: 'aot', passes: all });
    const executable = join(directory, result.artifact.filename);
    const bytes = Buffer.from(result.artifact.base64, 'base64');
    assert.equal(bytes.length, result.artifact.bytes);
    await writeFile(executable, bytes, { mode: 0o755 });
    for (const x of [5, -14, 2147483647]) {
      const expected = (await compile({ ...options, x, passes: all })).value;
      assert.equal((await exec(executable, [String(x), '8'])).stdout.trim(), String(expected));
    }
    await assert.rejects(exec(executable, ['abc', '8']), { code: 2 });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

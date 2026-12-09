// Генерация Go из числовых слотов IR и сборка нативного файла.
// Пользовательский текст и имена не попадают в Go или команду сборки.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { InputError } from './language.mjs';

const build = promisify(execFile);
const operators = { add: '+', sub: '-', mul: '*' };
let building = false;

export function emitGo(instructions) {
  const stack = [];
  const locals = new Map([[0, 'x'], [1, 'y']]);
  const statements = ['  _, _ = x, y'];
  for (const [op, operand] of instructions) {
    if (op === 'get') {
      stack.push(locals.get(operand));
    } else if (op === 'set') {
      const name = 'v' + operand;
      statements.push('  ' + name + ' := ' + stack.pop(), '  _ = ' + name);
      locals.set(operand, name);
    } else {
      const name = 't' + statements.length;
      let expression = String(operand);
      if (op !== 'const') {
        const right = stack.pop();
        expression = stack.pop() + ' ' + operators[op] + ' ' + right;
      }
      statements.push('  var ' + name + ' int32 = ' + expression);
      stack.push(name);
    }
  }
  statements.push('  return ' + stack.pop());
  return [
    'package main',
    'import ("fmt"; "os"; "strconv")',
    'func run(x, y int32) int32 {',
    ...statements,
    '}',
    'func main() {',
    '  if len(os.Args) != 3 { fmt.Fprintln(os.Stderr, "usage: program x y"); os.Exit(2) }',
    '  x, e1 := strconv.ParseInt(os.Args[1], 10, 32)',
    '  y, e2 := strconv.ParseInt(os.Args[2], 10, 32)',
    '  if e1 != nil || e2 != nil { fmt.Fprintln(os.Stderr, "arguments must be int32"); os.Exit(2) }',
    '  fmt.Println(run(int32(x), int32(y)))',
    '}'
  ].join('\n');
}

export async function buildNative(instructions) {
  if (building) throw new InputError('BUSY', 'Сборка уже выполняется. Повторите запрос позже.', 503);
  building = true;
  let directory;
  try {
    directory = await mkdtemp(join(tmpdir(), 'calcir-'));
    const filename = process.platform === 'win32' ? 'calcir-program.exe' : 'calcir-program';
    const target = { x64: 'amd64', arm64: 'arm64', ia32: '386' }[process.arch];
    const os = { win32: 'windows', linux: 'linux', darwin: 'darwin' }[process.platform];
    if (!target || !os) throw new InputError('TARGET', 'Эта платформа не поддерживается для AOT.', 503);

    await writeFile(join(directory, 'main.go'), emitGo(instructions));
    try {
      await build('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', filename, 'main.go'], {
        cwd: directory,
        timeout: 90000,
        windowsHide: true,
        env: {
          ...process.env, GOOS: os, GOARCH: target, GOTOOLCHAIN: 'local',
          CGO_ENABLED: '0', GO111MODULE: 'off', GOPROXY: 'off', GOFLAGS: ''
        }
      });
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new InputError('TOOLCHAIN', 'Для сборки AOT установите Go и добавьте его в PATH.', 503);
      }
      console.error('Ошибка go build:', error.message);
      throw new InputError('BUILD', 'Не удалось получить нативный файл. Проверьте конфигурацию Go и журнал сервера.', 503);
    }
    const bytes = await readFile(join(directory, filename));
    return { filename, target: os + '/' + target, bytes: bytes.length, base64: bytes.toString('base64') };
  } finally {
    try {
      if (directory) await rm(directory, { recursive: true, force: true });
    } finally {
      building = false;
    }
  }
}

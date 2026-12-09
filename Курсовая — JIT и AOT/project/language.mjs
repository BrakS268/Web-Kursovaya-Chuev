// Синтаксический анализ CalcIR. Индексы локальных переменных
// разрешаются при чтении, поэтому последующие этапы работают с числами.
export const SOURCE_LIMIT = 8192;
const TOKEN_LIMIT = 384;
const DEPTH_LIMIT = 40;

export class InputError extends Error {
  constructor(code, message, status = 400, line, column) {
    super(message);
    Object.assign(this, { code, status, line, column });
  }
}

function tokens(source) {
  const pattern = /\s+|\/\/[^\r\n]*|[A-Za-z_][A-Za-z_0-9]*|[0-9]+|[+*();=-]|[^]/g;
  const result = [];
  let line = 1;
  let column = 1;
  for (const [value] of source.matchAll(pattern)) {
    if (!/^\s|^\/\//.test(value)) {
      result.push({ value, line, column });
      if (result.length > TOKEN_LIMIT) {
        throw new InputError('LIMIT', 'Допустимо не более 384 токенов.', 400, line, column);
      }
    }
    const parts = value.split(/\r\n|\n|\r/);
    line += parts.length - 1;
    column = parts.length === 1 ? column + value.length : parts.at(-1).length + 1;
  }
  return [...result, { value: '<конец>', line, column }];
}

export function parse(source) {
  const input = tokens(source);
  const scope = new Map([['x', 0], ['y', 1]]);
  const names = ['x', 'y'];
  const bindings = [];
  let index = 0;
  const peek = () => input[index];
  const fail = (message, token = peek()) => {
    throw new InputError('SYNTAX', message, 400, token.line, token.column);
  };
  function accept(value) {
    if (peek().value !== value) return false;
    index++;
    return true;
  }
  function expect(value) {
    if (!accept(value)) fail('Ожидалось «' + value + '».');
  }

  // Два уровня бинарного приоритета. Префиксный минус
  // понижается до вычитания из нуля.
  function atom(depth) {
    if (depth > DEPTH_LIMIT) fail('Слишком глубокая вложенность выражения.');
    const token = peek();
    if (accept('(')) {
      const value = expression(depth + 1);
      expect(')');
      return value;
    }
    if (accept('-')) {
      if (accept('2147483648')) return { kind: 'const', value: -2147483648 };
      return { kind: 'op', op: '-', left: { kind: 'const', value: 0 }, right: atom(depth + 1) };
    }
    if (/^[0-9]+$/.test(token.value)) {
      const value = Number(token.value);
      if (value > 2147483647) fail('Литерал выходит за границы i32.', token);
      index++;
      return { kind: 'const', value };
    }
    if (!scope.has(token.value)) fail('Неизвестное имя или недопустимый операнд «' + token.value + '».');
    index++;
    return { kind: 'get', slot: scope.get(token.value) };
  }

  function product(depth) {
    let left = atom(depth);
    while (accept('*')) left = { kind: 'op', op: '*', left, right: atom(depth) };
    return left;
  }
  function expression(depth) {
    let left = product(depth);
    while (['+', '-'].includes(peek().value)) {
      const op = input[index++].value;
      left = { kind: 'op', op, left, right: product(depth) };
    }
    return left;
  }

  while (accept('let')) {
    const name = peek().value;
    if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(name) || ['let', 'return'].includes(name)) {
      fail('Ожидалось имя переменной.');
    }
    if (scope.has(name)) fail('Имя «' + name + '» уже объявлено.');
    index++;
    expect('=');
    const value = expression(0);
    expect(';');
    const slot = names.length;
    scope.set(name, slot);
    names.push(name);
    bindings.push({ slot, value });
  }
  expect('return');
  const result = expression(0);
  expect(';');
  expect('<конец>');
  return { names, bindings, result };
}

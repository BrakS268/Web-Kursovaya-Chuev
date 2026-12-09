// Генератор бинарного WebAssembly без импортов, памяти и циклов.
const I32 = 0x7f;
const opcodes = { const: 0x41, get: 0x20, set: 0x21, add: 0x6a, sub: 0x6b, mul: 0x6c };

function unsigned(value) {
  const bytes = [];
  do {
    const part = value & 0x7f;
    value >>>= 7;
    bytes.push(part | (value ? 0x80 : 0));
  } while (value);
  return bytes;
}

function signed(value) {
  const bytes = [];
  for (;;) {
    const part = value & 0x7f;
    value >>= 7;
    if ((value === 0 && !(part & 0x40)) || (value === -1 && (part & 0x40))) {
      return [...bytes, part];
    }
    bytes.push(part | 0x80);
  }
}

export function emitWasm(instructions, localCount) {
  const section = (id, bytes) => [id, ...unsigned(bytes.length), ...bytes];
  const locals = localCount ? [1, ...unsigned(localCount), I32] : [0];
  const code = instructions.flatMap(([op, value]) => {
    const immediate = op === 'const' ? signed(value) : value === undefined ? [] : unsigned(value);
    return [opcodes[op], ...immediate];
  });
  const body = [...locals, ...code, 0x0b];
  return Uint8Array.from([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, [1, 0x60, 2, I32, I32, 1, I32]),
    ...section(3, [1, 0]),
    ...section(7, [1, 3, 0x72, 0x75, 0x6e, 0, 0]),
    ...section(10, [1, ...unsigned(body.length), ...body])
  ]);
}

// Проходы над общим IR и его стековое представление для кодогенераторов.
export const PASSES = ['fold', 'identity', 'dead'];
const opcode = { '+': 'add', '-': 'sub', '*': 'mul' };
const immediate = (node, value) => node.kind === 'const' && node.value === value;

function fold(node) {
  const { left, right, op } = node;
  if (left.kind !== 'const' || right.kind !== 'const') return node;
  const a = left.value;
  const b = right.value;
  const value = op === '*' ? Math.imul(a, b) : (op === '+' ? a + b : a - b) | 0;
  return { kind: 'const', value };
}

function identity(node) {
  const { left, right, op } = node;
  if (op === '+' && immediate(left, 0)) return right;
  if ((op === '+' || op === '-') && immediate(right, 0)) return left;
  if (op === '*' && immediate(left, 1)) return right;
  if (op === '*' && immediate(right, 1)) return left;
  return node;
}

function rewrite(node, rule) {
  if (node.kind !== 'op') return node;
  return rule({ ...node, left: rewrite(node.left, rule), right: rewrite(node.right, rule) });
}

function collect(node, live) {
  if (node.kind === 'get') live.add(node.slot);
  if (node.kind === 'op') {
    collect(node.left, live);
    collect(node.right, live);
  }
}

// В обратном обходе сохраняются только определения,
// от которых зависит возвращаемое значение.
function eliminateDead(program) {
  const live = new Set();
  collect(program.result, live);
  const kept = [];
  for (const binding of program.bindings.toReversed()) {
    if (!live.has(binding.slot)) continue;
    kept.push(binding);
    collect(binding.value, live);
  }
  return { ...program, bindings: kept.reverse() };
}

export function linearize(program) {
  const instructions = [];
  function emit(node) {
    if (node.kind === 'op') {
      emit(node.left);
      emit(node.right);
      instructions.push([opcode[node.op]]);
    } else {
      instructions.push([node.kind, node.kind === 'const' ? node.value : node.slot]);
    }
  }
  for (const binding of program.bindings) {
    emit(binding.value);
    instructions.push(['set', binding.slot]);
  }
  emit(program.result);
  return instructions;
}

export function optimize(program, selected) {
  let current = program;
  let before = linearize(current).length;
  const trace = [];
  for (const pass of PASSES.filter(name => selected.includes(name))) {
    if (pass === 'dead') {
      current = eliminateDead(current);
    } else {
      const rule = pass === 'fold' ? fold : identity;
      current = {
        ...current,
        bindings: current.bindings.map(binding => ({ ...binding, value: rewrite(binding.value, rule) })),
        result: rewrite(current.result, rule)
      };
    }
    const after = linearize(current).length;
    trace.push({ pass, before, after });
    before = after;
  }
  return { program: current, trace };
}

export function printIR(instructions, names) {
  return instructions.map(([op, operand]) => {
    if (op === 'const') return 'i32.const ' + operand;
    if (op === 'get' || op === 'set') return 'local.' + op + ' $' + names[operand];
    return 'i32.' + op;
  }).join('\n');
}

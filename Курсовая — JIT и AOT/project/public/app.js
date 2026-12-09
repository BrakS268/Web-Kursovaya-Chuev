// Контроллер рабочей области: форма, API, диагностика и выгрузка AOT.
const $ = id => document.getElementById(id);
const form = $('workbench');
const primary = $('submit');
const status = $('status');
const examples = {
  main: { source: $('source').value, x: 5, y: 8 },
  overflow: { source: 'return x + 1;', x: 2147483647, y: 0 },
  invalid: { source: 'return missing + 1;', x: 0, y: 0 }
};
const labels = {
  fold: 'Свёртка констант',
  identity: 'Алгебраические тождества',
  dead: 'Удаление неиспользуемых объявлений'
};
let artifact;

function updateMode() {
  const jit = form.elements.mode.value === 'jit';
  $('arguments').hidden = !jit;
  form.elements.x.disabled = !jit;
  form.elements.y.disabled = !jit;
  primary.textContent = jit ? 'Выполнить JIT' : 'Собрать AOT';
}

$('example').addEventListener('change', event => {
  const example = examples[event.currentTarget.value];
  $('source').value = example.source;
  form.elements.x.value = example.x;
  form.elements.y.value = example.y;
});
form.addEventListener('change', event => {
  if (event.target.name === 'mode') updateMode();
});

function display(data) {
  const jit = data.mode === 'jit';
  artifact = data.artifact;
  $('outcome').textContent = jit
    ? 'JIT · возвращённое значение: ' + data.value
    : 'AOT · ' + artifact.target + ' · ' + artifact.bytes.toLocaleString('ru') + ' байт';
  $('timing').textContent = 'Сборка: ' + data.compileMs + ' мс' +
    (jit ? ' · вызов: ' + data.runMs + ' мс · WebAssembly: ' + data.wasmBytes + ' байт' : '');
  for (const [id, label] of [['before', 'IR до оптимизации'], ['after', 'IR после оптимизации']]) {
    $(id + '-title').textContent = label + ' · ' + data[id].count + ' инструкций';
    $(id).textContent = data[id].ir;
  }
  $('trace').replaceChildren();
  const lines = data.trace.length
    ? data.trace.map(item => labels[item.pass] + ' · ' + item.before + ' → ' + item.after)
    : ['Проходы отключены'];
  for (const line of lines) {
    const item = document.createElement('li');
    item.textContent = line;
    $('trace').append(item);
  }
  $('download').hidden = jit;
  $('results').hidden = false;
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const data = new FormData(form);
  const mode = data.get('mode');
  const payload = { source: $('source').value, mode, passes: data.getAll('pass') };
  if (mode === 'jit') {
    payload.x = Number(data.get('x'));
    payload.y = Number(data.get('y'));
  }
  primary.disabled = true;
  $('results').hidden = true;
  artifact = undefined;
  status.classList.remove('error');
  status.textContent = mode === 'aot' ? 'Собирается нативный файл…' : 'Компилируется программа…';
  try {
    const response = await fetch('/api/compile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const output = await response.json();
    if (!response.ok) {
      const problem = output.error;
      const location = problem.line ? ' (строка ' + problem.line + ', столбец ' + problem.column + ')' : '';
      throw new Error(problem.message + location);
    }
    display(output);
    status.textContent = mode === 'aot' ? 'Нативный файл готов.' : 'Программа выполнена.';
  } catch (error) {
    status.textContent = error instanceof TypeError ? 'Сервер недоступен. Проверьте запуск приложения.' : error.message;
    status.classList.add('error');
  } finally {
    primary.disabled = false;
  }
});

$('download').addEventListener('click', () => {
  if (!artifact) return;
  const bytes = Uint8Array.fromBase64(artifact.base64);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = artifact.filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
});
updateMode();

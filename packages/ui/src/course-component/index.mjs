import { calculateFormula, evaluateCourseOutput, wordPlaces } from '@xunjie/contracts/course-component-design';
import { connectCourseHost, courseDocument, scriptValue } from './document.mjs';
export { renderConnectionComponent } from './connections.mjs';

// The host and file preview both open this document in an isolated frame. Only trusted
// renderer functions travel as code. All strings from the author enter the DOM as text.
function mount(design, frames, evaluate, places, formula, connectHost) {
  const main = document.querySelector('main');
  const values = Object.fromEntries(design.inputs.map(input => [input.id, input.initial]));
  const bound = new Set(design.snapshot?.ports.map(port => port.to));
  const updates = [];
  let hostReadOnly = false;
  function add(parent, tag, className, content) {
    const item = document.createElement(tag);
    if (className) item.className = className;
    if (content !== undefined) item.textContent = content;
    parent.append(item);
    return item;
  }
  function update() { for (const draw of updates) draw(); }
  function format(value) { return typeof value === 'number' ? String(value).replace(/^-/, '−') : value; }
  function setText(item, text) { if (item.textContent !== text) item.textContent = text; }
  const header = add(main, 'header');
  add(header, 'h1', '', design.title);
  add(header, 'p', '', design.instruction);
  const layout = add(main, 'div', 'layout');
  const controls = add(layout, 'div', 'controls');
  const observation = add(layout, 'div', 'observation');
  if (design.material) {
    const excerpt = add(controls, 'section', 'material');
    add(excerpt, 'h2', '', design.material.label);
    add(excerpt, 'blockquote', '', design.material.text);
    if (design.material.source) add(excerpt, 'p', 'attribution', design.material.source);
  }
  if (frames.length) {
    const source = add(controls, 'div', 'source');
    const label = add(source, frames.length > 1 ? 'label' : 'span', 'source-label', '教学样本 · ' + design.snapshot.source);
    if (frames.length > 1) {
      const select = add(source, 'select');
      select.id = 'frame-source';
      label.htmlFor = select.id;
      frames.forEach((frame, index) => { add(select, 'option', '', frame.label).value = String(index); });
      select.onchange = () => { Object.assign(values, frames[Number(select.value)].inputs); update(); };
      updates.push(() => { select.disabled = hostReadOnly; });
    } else add(source, 'span', '', frames[0].label);
    add(source, 'small', '', design.snapshot.timing);
    Object.assign(values, frames[0].inputs);
  }
  function drawWord(field, input) {
    const reading = design.outputs.find(output => output.kind === 'reading' && output.word === input.id);
    const scroll = add(field, 'div', 'bus-scroll');
    scroll.setAttribute('aria-label', input.label);
    const grid = add(scroll, 'div', 'bus');
    grid.style.setProperty('--width', String(input.width));
    const columns = places(input.width, input.order, false);
    add(grid, 'span', 'axis', '位号');
    for (const { bit } of columns) add(grid, 'span', 'position', String(bit)).dataset.bit = String(bit);
    add(grid, 'span', 'axis', '位值');
    const digits = columns.map(({ bit }) => {
      const element = add(grid, bound.has(input.id) ? 'span' : 'button', 'digit');
      element.dataset.bit = String(bit);
      if (element.tagName === 'BUTTON') {
        element.type = 'button';
        element.setAttribute('aria-label', input.label + ' 位 ' + bit);
        element.onclick = () => { values[input.id] ^= 1 << bit; update(); };
      }
      return element;
    });
    const weights = [];
    if (reading) {
      add(grid, 'span', 'axis', '位权');
      for (const { bit } of columns) {
        const weight = add(grid, 'span', 'weight');
        weight.dataset.bit = String(bit);
        weights.push(weight);
      }
    }
    updates.push(() => {
      const current = places(input.width, input.order, reading && values[reading.mode] === 'twos');
      current.forEach(({ bit, weight }, index) => {
        const on = Boolean((values[input.id] >> bit) & 1), element = digits[index];
        setText(element, on ? '1' : '0');
        element.dataset.on = String(on);
        if (element.tagName === 'BUTTON') {
          element.setAttribute('aria-pressed', String(on));
          element.disabled = hostReadOnly;
        }
        if (reading) {
          setText(weights[index], (weight > 0 ? '+' : '') + format(weight));
          weights[index].dataset.negative = String(weight < 0);
        }
      });
    });
  }
  for (const input of design.inputs) {
    const field = add(design.material && input.kind === 'choice' ? observation : controls, 'fieldset');
    field.dataset.input = input.id;
    add(field, 'legend', '', input.label + (input.unit ? '（' + input.unit + '）' : ''));
    if (input.kind === 'bits') { drawWord(field, input); continue; }
    if (input.kind === 'choice') {
      const group = add(field, 'div', 'choices' + (design.material ? ' reading-options' : ''));
      for (const option of input.options) {
        const label = add(group, 'label', 'option');
        const radio = add(label, 'input');
        radio.type = 'radio'; radio.name = 'choice-' + input.id; radio.value = option.id;
        add(label, 'span', '', option.label);
        radio.onchange = () => { values[input.id] = option.id; update(); };
        updates.push(() => { radio.checked = values[input.id] === option.id; radio.disabled = hostReadOnly || bound.has(input.id); });
      }
      continue;
    }
    const entry = add(field, 'input');
    entry.type = 'number'; entry.step = 'any'; entry.required = true;
    entry.min = String(input.min); entry.max = String(input.max); entry.value = String(input.initial);
    entry.setAttribute('aria-label', input.label);
    const hint = add(field, 'p', 'hint', '请输入 ' + format(input.min) + ' 至 ' + format(input.max) + ' 之间的数值。');
    hint.id = 'range-' + input.id; entry.setAttribute('aria-describedby', hint.id);
    entry.oninput = () => { values[input.id] = entry.validity.valid ? entry.valueAsNumber : null; update(); };
    updates.push(() => {
      entry.readOnly = hostReadOnly || bound.has(input.id);
      if (bound.has(input.id)) entry.value = String(values[input.id]);
      hint.hidden = values[input.id] !== null;
      entry.setAttribute('aria-invalid', String(!hint.hidden));
    });
  }
  const ordered = [design.outputs.find(item => item.id === design.contrast.output),
    ...design.outputs.filter(item => item.id !== design.contrast.output)];
  for (const output of ordered) {
    const section = add(observation, 'section', 'result');
    section.dataset.output = output.id;
    const heading = add(section, 'h2', '', output.label);
    heading.id = 'output-' + output.id;
    const display = add(section, 'output', output.kind === 'feedback' ? 'feedback' : 'value');
    display.setAttribute('aria-labelledby', heading.id);
    if (output.unit) add(section, 'span', 'unit', output.unit);
    const equation = output.kind === 'reading' && add(section, 'div', 'equation');
    const range = equation && add(section, 'p', 'hint');
    updates.push(() => {
      let result;
      try { result = evaluate(output, design.inputs, values, places, formula); } catch { result = null; }
      setText(display, result == null ? (output.kind === 'feedback' ? '选择一项，查看依据。' : '等待有效输入') : format(result));
      if (equation) {
        const word = design.inputs.find(item => item.id === output.word);
        const signed = values[output.mode] === 'twos';
        const terms = places(word.width, word.order, signed)
          .filter(({ bit }) => word.width <= 4 || ((values[word.id] >> bit) & 1))
          .map(({ bit, weight }) => ((values[word.id] >> bit) & 1) + '×' + (weight < 0 ? '(' + format(weight) + ')' : weight));
        setText(equation, terms.join(' + ') || '0');
        const lower = signed ? -(2 ** (word.width - 1)) : 0;
        const upper = 2 ** (word.width - Number(signed)) - 1;
        setText(range, word.width + ' 位' + (signed ? '补码' : '无符号') + '范围　' + format(lower) + ' 至 ' + upper);
      }
    });
  }
  update();
  connectHost(readOnly => { hostReadOnly = readOnly; update(); });
}

export function renderCourseComponent(design, frames) {
  const { title, instruction, material, inputs, outputs, contrast, snapshot } = design;
  const config = scriptValue({ title, instruction, material, inputs, outputs, contrast, snapshot: snapshot && {
    source: snapshot.source, timing: snapshot.timing, ports: snapshot.ports } });
  const run = '(' + mount.toString() + ')(' + [config, scriptValue(frames), evaluateCourseOutput.toString(),
    wordPlaces.toString(), calculateFormula.toString(), connectCourseHost.toString()].join(',') + ');';
  return courseDocument(title, run);
}
export { renderAuthoredComponent } from './authored.mjs';

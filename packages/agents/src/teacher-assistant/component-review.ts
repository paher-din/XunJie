import { calculateFormula, evaluateCourseOutput, wordPlaces, type CourseComponentDesign,
  type CourseFrame, type CourseInput, type CourseValues } from '@xunjie/contracts/course-component-design';

function unique(ids: string[], subject: string) {
  if (new Set(ids).size !== ids.length) throw new Error(subject + '含重复标识。');
}
function sameKeys(keys: string[], expected: string[]) {
  return keys.length === expected.length && expected.every(key => keys.includes(key));
}
function accepts(input: CourseInput, value: unknown) {
  if (input.kind === 'choice') return input.options.some(option => option.id === value);
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  return input.kind === 'bits' ? Number.isInteger(value) && value >= 0 && value < 2 ** input.width
    : value >= input.min && value <= input.max;
}

function resolveFrames({ inputs, snapshot }: CourseComponentDesign): CourseFrame[] {
  if (!snapshot) return [];
  unique(snapshot.ports.map(port => port.id), '采样输出');
  unique(snapshot.ports.map(port => port.to), '接收端口');
  unique(snapshot.frames.map(frame => frame.label), '样本名称');
  for (const port of snapshot.ports) {
    const input = inputs.find(input => input.id === port.to);
    if (!input || input.kind !== port.kind) throw new Error(port.id + ' 必须连接同类型的输入端口：' + port.to);
    if (port.kind === 'bits' && input.kind === 'bits' && (input.width !== port.width || input.order !== port.order))
      throw new Error(port.id + ' 与 ' + input.id + ' 的位宽或位序不一致。');
    if (port.kind === 'number' && input.kind === 'number' && port.unit !== input.unit)
      throw new Error(port.id + ' 与 ' + input.id + ' 的单位不一致。');
    if (port.kind === 'choice' && input.kind === 'choice' && !sameKeys(port.options, input.options.map(item => item.id)))
      throw new Error(port.id + ' 与 ' + input.id + ' 的选项标识不一致。');
  }
  return snapshot.frames.map(frame => {
    if (!sameKeys(Object.keys(frame.values), snapshot.ports.map(port => port.id))) throw new Error(frame.label + ' 的采样端口不完整或多余。');
    const entries = snapshot.ports.map(port => {
      let value = frame.values[port.id];
      if (port.kind === 'bits') {
        if (typeof value !== 'string' || value.length !== port.width || /[^01]/.test(value))
          throw new Error(frame.label + ' 的 ' + port.id + ' 需要完整、已确定的二进制位串。');
        value = parseInt(port.order === 'msb-first' ? value : [...value].reverse().join(''), 2);
      }
      if (!accepts(inputs.find(input => input.id === port.to)!, value)) throw new Error(frame.label + ' 的采样值不在输入端口范围内。');
      return [port.to, value] as const;
    });
    return { label: frame.label, inputs: Object.fromEntries(entries) as CourseValues };
  });
}

function agrees(actual: string | number | null, expected: string | number | null | undefined) {
  return typeof actual === 'number' && typeof expected === 'number' ? Math.abs(actual - expected) <= 1e-9 : actual === expected;
}

export function reviewCourseComponent(design: CourseComponentDesign) {
  const { inputs, outputs, checks, contrast } = design;
  unique([...inputs, ...outputs].map(port => port.id), '输入与输出端口');
  unique(checks.map(check => check.id), '验收样例');
  for (const input of inputs) {
    if (input.kind === 'choice') {
      unique(input.options.map(option => option.id), input.label + '的选项');
      unique(input.options.map(option => option.label), input.label + '的选项名称');
    }
    if (!(input.kind === 'choice' && input.initial === null) && !accepts(input, input.initial))
      throw new Error(input.label + ' 的初值超出端口范围。');
  }
  for (const output of outputs) {
    if (output.kind === 'reading') {
      const word = inputs.find(input => input.id === output.word), mode = inputs.find(input => input.id === output.mode);
      if (word?.kind !== 'bits' || mode?.kind !== 'choice' || !sameKeys(mode.options.map(item => item.id), ['unsigned', 'twos']) || mode.initial === null)
        throw new Error(output.id + ' 需要位串输入和含 unsigned、twos 的读法输入，且有初始读法。');
      if (outputs.some(other => other.kind === 'reading' && other.word === word.id && other.mode !== mode.id))
        throw new Error(word.label + ' 的位权只能对应一组读法。');
    }
    if (output.kind === 'feedback') {
      const choice = inputs.find(input => input.id === output.choice);
      if (choice?.kind !== 'choice' || !sameKeys(Object.keys(output.responses), choice.options.map(option => option.id)))
        throw new Error(output.id + ' 的反馈必须逐一对应选择端口的选项标识。');
    }
  }
  const frames = resolveFrames(design);
  const initial: CourseValues = Object.fromEntries(inputs.map(input => [input.id, input.initial]));
  if (frames[0] && Object.entries(frames[0].inputs).some(([id, value]) => initial[id] !== value))
    throw new Error('已连接端口的初值须与首个样本一致。');
  const read = (output: typeof outputs[number], state: CourseValues) =>
    evaluateCourseOutput(output, inputs, state, wordPlaces, calculateFormula);
  for (const output of outputs) read(output, initial);
  for (const check of checks) {
    if (!sameKeys(Object.keys(check.inputs), inputs.map(port => port.id)) ||
      !sameKeys(Object.keys(check.expected), outputs.map(port => port.id))) throw new Error(check.id + ' 应按标识覆盖每个输入和输出。');
    for (const input of inputs) if (!accepts(input, check.inputs[input.id])) throw new Error(check.id + ' 的输入不在端口范围内：' + input.id);
    if (frames.length && !frames.some(frame => Object.entries(frame.inputs).every(([id, value]) => check.inputs[id] === value)))
      throw new Error(check.id + ' 的已连接输入无法从同一个样本读到。');
    for (const output of outputs) {
      const actual = read(output, check.inputs);
      if (!agrees(actual, check.expected[output.id]))
        throw new Error(check.id + ' 的 ' + output.id + ' 预期 ' + check.expected[output.id] + '，得到 ' + actual);
    }
  }
  const before = checks.find(check => check.id === contrast.before), after = checks.find(check => check.id === contrast.after);
  const action = inputs.find(input => input.id === contrast.input), focus = outputs.find(output => output.id === contrast.output);
  if (!action || !focus || !before || !after) throw new Error('教学对照必须引用存在的操作输入、观察输出和两个样例。');
  const dependencies = (output: typeof outputs[number]) => output.kind === 'reading' ? [output.word, output.mode]
    : output.kind === 'feedback' ? [output.choice] : output.formula.trim().split(/\s+/);
  if (!dependencies(focus).includes(action.id)) throw new Error('主要观察输出没有读取指定的操作输入：' + action.id);
  for (const input of inputs) if (!outputs.some(output => dependencies(output).includes(input.id)))
    throw new Error('输入端口未被任何观察输出使用：' + input.id);
  if (before.inputs[action.id] === after.inputs[action.id] ||
    inputs.some(input => input.id !== action.id && before.inputs[input.id] !== after.inputs[input.id]))
    throw new Error('两个对照样例必须只改变指定的操作输入：' + action.id);
  if (agrees(read(focus, before.inputs), read(focus, after.inputs)) !== (contrast.effect === 'holds'))
    throw new Error('两个样例的实际输出与声明的变化或不变量不一致。');
  return { frames, review: { goal: design.goal, action: action.label, observation: focus.label,
    before: before.expected[focus.id]!, after: after.expected[focus.id]!,
    connections: design.snapshot?.ports.map(port => port.id + ' → ' + port.to) ?? [] } };
}

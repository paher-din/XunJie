import { readFile } from 'node:fs/promises';

const files = process.argv.slice(2);
if (!files.length) throw new Error('Pass matching report JSON files from A, B and optionally B-lazy.');
const reports = await Promise.all(files.map(async file => JSON.parse(await readFile(file, 'utf8'))));
const reference = reports[0];
for (const report of reports) {
  for (const key of ['mode', 'protocol', 'model', 'datasetDigest', 'methodologyDigest']) {
    if (report[key] !== reference[key]) throw new Error('Comparison mismatch: ' + key);
  }
}

const keyOf = (report, example) => `${report.repetition}:${example.id}`;
const variants = new Map();
for (const report of reports) {
  const variant = report.variant ?? report.arm;
  const group = variants.get(variant) ?? new Map();
  for (const example of report.cases) {
    const key = keyOf(report, example);
    if (group.has(key)) throw new Error(`${variant} contains repeated sample ${key}`);
    group.set(key, example);
  }
  variants.set(variant, group);
}
if (!variants.has('A') || variants.size < 2) throw new Error('Comparison requires A and a candidate.');
const keys = [...variants.get('A').keys()].filter(key => [...variants.values()].every(group => group.has(key)));
const sceneNames = [...new Set(keys.map(key => variants.get('A').get(key).scene))];

const sum = values => values.reduce((total, value) => total + value, 0);
const available = values => ({ known: values.filter(Number.isFinite).length, total: values.length,
  sum: values.every(Number.isFinite) ? sum(values) : null });
function quantile(values, fraction) {
  if (!values.length) return null;
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1];
}

function billable(usage, protocol) {
  if (!usage) return {};
  const { inputTokens, outputTokens, cachedInputTokens, cacheCreationInputTokens } = usage;
  // Anthropic-format usage reports uncached input separately, while OpenAI-format usage is total input.
  const input = protocol === 'messages' && Number.isFinite(inputTokens)
    ? inputTokens + (cachedInputTokens ?? 0) + (cacheCreationInputTokens ?? 0) : inputTokens;
  return { input, output: outputTokens, cached: cachedInputTokens };
}

function stats(samples) {
  const requests = samples.flatMap(example => example.turns.flatMap(turn => turn.requests));
  const expectedCalls = sum(samples.map(example => example.modelRequests - (example.historySeed?.requests.length ?? 0)));
  const unassociatedRequests = Math.max(0, expectedCalls - requests.length);
  const usage = reference.mode === 'live' ? requests.map(request => billable(request.usage, reference.protocol)) : [];
  for (let i = 0; reference.mode === 'live' && i < unassociatedRequests; i++) usage.push({});
  const elapsed = samples.filter(example => example.turns.length).map(example => sum(example.turns.map(turn => turn.elapsedMs)));
  const items = [...new Set(samples.map(example => example.id))];
  const checks = [...new Set(samples.flatMap(example => Object.keys(example.checks)))];
  const completePasses = items.filter(id => {
    const repetitions = samples.filter(example => example.id === id);
    return repetitions.length === (reference.mode === 'live' ? 3 : 1) && repetitions.every(example => example.checks.pass);
  }).length;

  return { runs: samples.length, items: items.length, completePasses,
    checks: Object.fromEntries(checks.map(check => [check, samples.filter(example => example.checks[check] === true).length])),
    failures: samples.filter(example => !example.checks.pass).map(example => ({ id: example.id,
      checks: checks.filter(check => example.checks[check] !== true),
      terminalStates: example.turns.map(turn => turn.reason || turn.state), setupError: example.executionError ?? null })),
    modelCalls: requests.length + unassociatedRequests,
    fixtureSeedCalls: sum(samples.map(example => example.historySeed?.requests.length ?? 0)), unassociatedRequests,
    bodyBytes: available(requests.map(request => request.bodyBytes)),
    systemBytes: available(requests.map(request => request.systemBytes)),
    toolsBytes: available(requests.map(request => request.toolsBytes)),
    inputTokens: usage.length ? available(usage.map(item => item.input)) : null,
    outputTokens: usage.length ? available(usage.map(item => item.output)) : null,
    cacheReadTokens: usage.length ? available(usage.map(item => item.cached)) : null,
    flashReferenceUsd: reference.protocol === 'chat-completions' && usage.length ? available(usage.map(item => {
      if (![item.input, item.output, item.cached].every(Number.isFinite) || item.cached > item.input) return null;
      return ((item.input - item.cached) * 0.15 + item.cached * 0.003 + item.output * 0.6) / 1_000_000;
    })) : null,
    taskLatencyMs: { known: elapsed.length, p50: quantile(elapsed, 0.50), p95: quantile(elapsed, 0.95) } };
}

const comparisons = {};
for (const [variant, group] of variants) {
  const samples = keys.map(key => group.get(key));
  comparisons[variant] = { matched: keys.length, unpaired: group.size - keys.length,
    overall: stats(samples), byScene: Object.fromEntries(sceneNames.map(scene => {
      const current = samples.filter(example => example.scene === scene);
      return [scene, { ...stats(current), heldOut: stats(current.filter(example => example.split === 'held-out')) }];
    })) };
}

console.log(JSON.stringify({ mode: reference.mode, protocol: reference.protocol, model: reference.model,
  datasetDigest: reference.datasetDigest, methodologyDigest: reference.methodologyDigest, comparisons }, null, 2));

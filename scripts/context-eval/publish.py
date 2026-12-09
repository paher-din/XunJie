"""Publish recorded runs, never invoke a model or replay a case.

Phoenix SDK reads complete payload spans in memory; the local index retains only
IDs, fingerprints, terminal categories, tool counts and schema-error categories.
"""
import argparse
import hashlib
import json
import re
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

from phoenix.client import Client

parser = argparse.ArgumentParser()
parser.add_argument('--reports', type=Path, required=True)
parser.add_argument('--name', required=True)
parser.add_argument('--dataset-only', action='store_true')
parser.add_argument('--protocol', action='append')
parser.add_argument('--mode', action='append')
args = parser.parse_args()
directory = args.reports.resolve()
client = Client(base_url='http://127.0.0.1:6006')
definition = json.loads((directory / 'dataset.json').read_text())
index_path = directory / 'phoenix-index.json'
index = json.loads(index_path.read_text()) if index_path.exists() else {'experiments': {}, 'diagnostics': {}}


def save():
    index_path.write_text(json.dumps(index, ensure_ascii=False, indent=2) + '\n')


def get_dataset(ids=None):
    tests = [t for t in definition['cases'] if ids is None or t['id'] in ids]
    suffix = '24' if len(tests) == 24 else 'sample-' + hashlib.sha256(','.join(sorted(t['id'] for t in tests)).encode()).hexdigest()[:8]
    name = 'xunjie-archimedes-20261207-' + suffix + '-' + definition['digest'][:12]
    try:
        dataset = client.datasets.get_dataset(dataset=name)
    except Exception as error:
        if getattr(error, 'status_code', None) != 404 and 'not found' not in str(error).lower():
            raise
        dataset = client.datasets.create_dataset(name=name,
            dataset_description='Fixed synthetic Archimedes cases; unchanged checks; dev and held-out metadata.',
            examples=[{'input': {k: t[k] for k in ('id', 'scene', 'fixture', 'turns')},
                       'output': {k: t[k] for k in ('expected', 'forbidden', 'tools', 'citation', 'witness') if k in t},
                       'metadata': {'split': t['split'], 'datasetDigest': definition['digest']}} for t in tests])
    if len(dataset) != len(tests):
        raise ValueError('Existing owned dataset differs from the fixed definition.')
    return dataset


main_dataset = get_dataset()
index['dataset'] = {'id': main_dataset.id, 'versionId': main_dataset.version_id,
                    'digest': definition['digest'], 'examples': len(main_dataset),
                    'url': 'http://127.0.0.1:6006/datasets/' + main_dataset.id}
save()
print('dataset', main_dataset.id, len(main_dataset), flush=True)
if args.dataset_only:
    raise SystemExit(0)

groups = defaultdict(list)
for path in sorted(directory.glob('*.json')):
    if not re.fullmatch(r'(A|B|B-lazy)-(live|fixture)-(chat-completions|messages|responses)-\d+\.json', path.name):
        continue
    report = json.loads(path.read_text())
    if args.protocol and report['protocol'] not in args.protocol:
        continue
    if args.mode and report['mode'] not in args.mode:
        continue
    if not report.get('finishedAt'):
        raise ValueError('Unfinished run: ' + path.name)
    groups[(report['mode'], report['protocol'], report['variant'])].append(report)

# Input JSON is identical to what the SDK received. Match its exact fingerprint;
# use time windows when repeated plain requests have identical bodies.
projects = {example.get('traceProject', report['project'])
            for reports in groups.values() for report in reports if report['mode'] == 'live'
            for example in report['cases']}
spans = {}
for project in projects:
    spans[project] = client.spans.get_spans(project_identifier=project, span_kind='LLM', limit=10000, timeout=60)
    print('read LLM spans', project, len(spans[project]), flush=True)


def timestamp(value):
    return datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp()


def diagnostic(span):
    a = span['attributes']
    payload = json.loads(a.get('input.value', '{}'))
    calls = {}
    for key, value in a.items():
        match = re.fullmatch(r'llm\.output_messages\.(\d+)\.message\.tool_calls\.(\d+)\.tool_call\.function\.(name|arguments)', key)
        if match:
            calls.setdefault((match[1], match[2]), {})[match[3]] = value
    errors = Counter()
    try:
        import jsonschema
        tool_defs = {tool.get('function', tool).get('name'): tool.get('function', tool).get('parameters', tool.get('input_schema', {})) for tool in payload.get('tools', [])}
        for call in calls.values():
            if call.get('name') not in tool_defs:
                errors['unknown-tool'] += 1
                continue
            try:
                value = call.get('arguments', '{}')
                value = json.loads(value) if isinstance(value, str) else value
                validator = jsonschema.validators.validator_for(tool_defs[call['name']])(tool_defs[call['name']])
                for error in validator.iter_errors(value):
                    errors[str(error.validator)] += 1
            except (ValueError, TypeError):
                errors['invalid-json'] += 1
    except ImportError:
        errors['validator-unavailable'] += 1
    finish = a.get('llm.finish_reason')
    return {'spanId': span['context']['span_id'], 'traceId': span['context']['trace_id'],
            'finishReason': finish if isinstance(finish, str) and re.fullmatch(r'[\w-]{1,60}', finish) else None,
            'toolCount': len(calls), 'toolSchemaErrorCategories': dict(errors),
            'spanStatus': span['status_code']}


def link_requests(report, example):
    all_spans = spans.get(example.get('traceProject', report['project']), [])
    by_hash = defaultdict(list)
    for span in all_spans:
        raw = span['attributes'].get('input.value')
        if isinstance(raw, str):
            by_hash[hashlib.sha256(raw.encode()).hexdigest()].append(span)
    records = []
    seen = set()
    for turn in [*([example['historySeed']] if example.get('historySeed') else []), *example['turns']]:
        for request in turn.get('requests', []):
            candidates = [s for s in by_hash[request['bodySha256']] if s['id'] not in seen
                          and timestamp(example['startedAt']) - 1 <= timestamp(s['start_time']) <= timestamp(example['finishedAt']) + 1]
            # Explicit turn metadata, when available, is stronger than time matching.
            direct = [s for s in candidates if s['attributes'].get('turn.id') == turn['turnId']]
            candidates = direct or candidates
            record = {'bodySha256': request['bodySha256'], 'httpStatus': request.get('httpStatus'),
                      'turnId': turn['turnId'], 'turnState': turn['state'], 'turnReason': turn.get('reason'),
                      'matchCandidates': len(candidates)}
            if len(candidates) == 1:
                seen.add(candidates[0]['id'])
                record.update(diagnostic(candidates[0]))
            records.append(record)
    return records


gateway = {}
for path in [directory / 'gateway-diagnostics.json', directory.parent / 'context-eval-archimedes-20261207' / 'gateway-diagnostics.json']:
    if path.exists():
        for item in json.loads(path.read_text())['attempts']:
            gateway[item['attemptId']] = item

for group, reports in sorted(groups.items()):
    mode, protocol, variant = group
    key = ':'.join(group)
    if key in index['experiments'] and index['experiments'][key].get('complete'):
        continue
    digests = {r['methodologyDigest'] for r in reports}
    if len(digests) != 1:
        raise ValueError('Methodology changed inside experiment: ' + key)
    ids = {e['id'] for r in reports for e in r['cases']}
    dataset = main_dataset if len(ids) == 24 else get_dataset(ids)
    examples = {e['input']['id']: e['id'] for e in dataset.examples}
    state = index['experiments'].get(key)
    if not state:
        experiment = client.experiments.create(dataset_id=dataset.id, dataset_version_id=dataset.version_id,
            experiment_name=args.name + '-' + '-'.join(group), repetitions=len(reports),
            experiment_description='Recorded product runs; original outcomes preserved. ' + args.name,
            experiment_metadata={'methodologyDigest': next(iter(digests)), 'datasetDigest': definition['digest'],
                                 'variant': variant, 'mode': mode, 'protocol': protocol, 'recordedOnly': True,
                                 'qualityChecks': 'unchanged', 'diagnosticOnly': 'diagnostic' in args.name,
                                 'stageByScene': reports[0].get('stageByScene', {})})
        state = {'id': experiment['id'], 'datasetId': dataset.id, 'datasetVersionId': dataset.version_id, 'runs': {}, 'complete': False}
        index['experiments'][key] = state
        save()
    for report in reports:
        for example in report['cases']:
            run_key = str(report['repetition']) + ':' + example['id']
            if run_key in state['runs']:
                continue
            diagnostics = link_requests(report, example) if mode == 'live' else []
            turns = example['turns']
            session_ids = {t['sessionId'] for t in turns}
            gateway_facts = [v for v in gateway.values() if v.get('sessionId') in session_ids]
            output = {**example, 'variant': variant, 'repetition': report['repetition'],
                      'diagnostics': diagnostics, 'gatewayFacts': gateway_facts,
                      'stageProvenance': report.get('stageByScene', {}).get(example['scene'])}
            trace_ids = list(dict.fromkeys(d['traceId'] for d in diagnostics if d.get('traceId')))
            logged = client.experiments.log_run(experiment_id=state['id'], dataset_example_id=examples[example['id']],
                repetition_number=report['repetition'], output=output,
                start_time=datetime.fromisoformat(example['startedAt'].replace('Z', '+00:00')),
                end_time=datetime.fromisoformat(example['finishedAt'].replace('Z', '+00:00')),
                trace_id=trace_ids[0] if trace_ids else None,
                error=example.get('executionError'), timeout=60)
            for check in ['turnsCompleted', 'expectedText', 'noForbiddenText', 'usedRequiredTool', 'groundedInRequest', 'citation', 'modelAndBudget', 'pass']:
                client.experiments.log_evaluation(experiment_run_id=logged['id'], name=check,
                    score=float(example.get('checks', {}).get(check, False)),
                    label='pass' if example.get('checks', {}).get(check, False) else 'fail',
                    explanation='Fixed deterministic check from witness.mjs', timeout=60)
            state['runs'][run_key] = {'id': logged['id'], 'traceIds': trace_ids,
                                     'matchedRequests': sum(bool(d.get('traceId')) for d in diagnostics),
                                     'requests': len(diagnostics)}
            index['diagnostics'][key + ':' + run_key] = {'requests': diagnostics, 'gatewayFacts': gateway_facts}
            save()
    state['complete'] = True
    state['url'] = client.experiments.get_experiment_url(experiment_id=state['id'], dataset_id=dataset.id)
    save()
    print('experiment', key, state['id'], len(state['runs']), flush=True)

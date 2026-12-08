import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runComponentDesignEvals } from '../dist/teacher-assistant/component-eval-runner.js';

describe('WP10 Phase 3 component design offline 4-track evaluation suite', () => {
  it('passes all positive cross-disciplinary, restraint/negative, red-team security, and version-regression cases', async () => {
    const report = await runComponentDesignEvals();
    const failures = report.cases.filter(item => !item.passed);
    assert.equal(
      report.failed,
      0,
      `Eval failures (${failures.length}/${report.total}):\n` + failures.map(f => `- [${f.track}] ${f.id}: ${f.error ?? f.detail}`).join('\n'),
    );
    assert.equal(report.tracks.length, 4);
    assert.deepEqual(
      report.tracks.map(t => [t.track, t.passed, t.total]),
      [
        ['positive-cross-disciplinary', 5, 5],
        ['restraint-negative', 4, 4],
        ['red-team-security', 4, 4],
        ['version-regression', 2, 2],
      ],
    );
    assert.equal(report.total, 15);
    assert.equal(report.passed, 15);
  });
});

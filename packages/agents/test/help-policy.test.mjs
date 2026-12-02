import assert from 'node:assert/strict';
import { test } from 'node:test';
import { teachingExplanationRules, teachingPublicArguments } from '../dist/workspace-assistant/help-policy.js';

const alu = helpPolicy => ({ course: { components: [{ definition: { manifest: { formatVersion: 3,
  runtime: { adapterId: 'icarus-alu' } } } }], ...(helpPolicy ? { helpPolicy } : {}) } });
const submission = { code: 'module alu(input [3:0] A, B, output [3:0] F); assign F = A + B; endmodule' };

test('a release that predates the new switches keeps the ALU explanation-only boundary', () => {
  const activity = alu({ version: 1, questions: 'allowed', scope: 'course' });
  assert.match(teachingExplanationRules(activity), /不能自写 testbench/);
  assert.deepEqual(teachingPublicArguments(activity, submission), { rejectedByHelpPolicy: true });
});

test('an explicit workspace and answer policy replaces the historical ALU defaults', () => {
  const allowed = alu({ version: 1, questions: 'allowed', scope: 'course', workspaceOps: 'allowed', answers: 'full' });
  assert.equal(teachingExplanationRules(allowed), '');
  assert.deepEqual(teachingPublicArguments(allowed, submission), submission);
  const readOnly = alu({ version: 1, questions: 'allowed', scope: 'course', workspaceOps: 'disabled', answers: 'full' });
  assert.equal(teachingExplanationRules(readOnly), '');
  assert.deepEqual(teachingPublicArguments(readOnly, submission), { rejectedByHelpPolicy: true });
  const steps = alu({ version: 1, questions: 'allowed', scope: 'course', workspaceOps: 'allowed', answers: 'steps' });
  assert.match(teachingExplanationRules(steps), /不能自写 testbench/);
  assert.deepEqual(teachingPublicArguments(steps, submission), submission);
});

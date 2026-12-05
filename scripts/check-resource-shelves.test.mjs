import assert from 'node:assert/strict';
import test from 'node:test';
import { shelfSubject, shelfViolations } from './check-resource-shelves.mjs';

const HOME = 'packages/ui/src/workspace/workspace-resource-library.css';

test('flags title and spacing written outside the shared shelf file', () => {
  const css = `
    .ws-task-dialog .workspace-resource-library-heading h2 { font-size: 15px; color: red; }
    .workspace-resource-library-body { margin-block-start: 10px; }
    .page .workspace-resource-library-actions { gap: 8px; }
  `;
  assert.deepEqual(
    shelfViolations('apps/web/src/product/course-ui.css', css).map(item => item.property),
    ['font-size', 'margin-block-start', 'gap'],
  );
});

test('allows variable overrides and stops at the shelf boundary', () => {
  const css = `
    .aside .workspace-resource-library { --library-heading-size: 15px; --library-body-gap: 10px; }
    .workspace-resource-library .capability-note { margin-top: 24px; font-size: 12px; }
    .workspace-resource-library-body > .detail { margin: 0; }
  `;
  assert.deepEqual(shelfViolations('apps/web/src/product/course-ui.css', css), []);
});

test('the shared file may style the shelf directly', () => {
  assert.deepEqual(shelfViolations(HOME, '.workspace-resource-library-heading h2 { font-size: 17px; }'), []);
});

test('reads the element a selector actually styles', () => {
  assert.equal(shelfSubject('.aside .workspace-resource-library-heading h2'), 'h2');
  assert.equal(shelfSubject('.workspace-resource-library[data-surface=personal]'), '.workspace-resource-library');
  assert.equal(shelfSubject('.workspace-resource-library .capability-note'), '');
});

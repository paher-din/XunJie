import assert from 'node:assert/strict';
import test from 'node:test';
import { findMissingHiddenRule, findPaneEntranceAnimations, findPostPaintScrollResets, findTabPanelsWithoutHidden } from './check-switch-stability.mjs';

const tsx = source => [{ file: 'apps/web/src/demo.tsx', source }];
const css = source => [{ file: 'apps/web/src/demo.css', css: source }];

test('flags a tab panel that only exists while its tab is active', () => {
  const issues = findTabPanelsWithoutHidden(tsx(`{tab === 'a' && <div role="tabpanel" id="p">x</div>}`));
  assert.equal(issues.length, 1);
});

test('accepts a panel that is kept and hidden', () => {
  assert.deepEqual(findTabPanelsWithoutHidden(tsx(`<div role="tabpanel" hidden={tab !== 'a'}>x</div>`)), []);
});

test('reads the whole opening tag, including a multi-line hidden prop', () => {
  const source = `<div\n  role="tabpanel"\n  hidden={tab !== 'a'}\n  id="p"\n>x</div>`;
  assert.deepEqual(findTabPanelsWithoutHidden(tsx(source)), []);
});

test('accepts the legacy preview scaffold by path', () => {
  const source = `<div role="tabpanel">x</div>`;
  assert.deepEqual(findTabPanelsWithoutHidden([{ file: 'packages/ui/src/teacher-design/PreviewDesignSupport.tsx', source }]), []);
});

test('flags a scroll reset that runs in useEffect', () => {
  const issues = findPostPaintScrollResets(tsx(`useEffect(() => { if (ref.current) ref.current.scrollTop = 0 }, [id])`));
  assert.equal(issues.length, 1);
});

test('accepts the same reset in useLayoutEffect', () => {
  assert.deepEqual(findPostPaintScrollResets(tsx(`useLayoutEffect(() => { ref.current.scrollTop = 0 }, [id])`)), []);
});

test('flags scrollTo(0, 0) but not a restore to a measured position', () => {
  assert.equal(findPostPaintScrollResets(tsx(`useEffect(() => { main.scrollTo(0, 0) }, [path])`)).length, 1);
  assert.deepEqual(findPostPaintScrollResets(tsx(`useEffect(() => { main.scrollTo(0, y) }, [path])`)), []);
});

test('honours an explicit allow comment next to the reset', () => {
  const source = `useEffect(() => {\n  // switch-stability-allow: rows and the reset land in one batch.\n  wrap.scrollTop = 0\n}, [sheet])`;
  assert.deepEqual(findPostPaintScrollResets(tsx(source)), []);
});

test('flags an entrance animation on a panel selector', () => {
  assert.equal(findPaneEntranceAnimations(css('.ws-toolpane { animation: fade-in 160ms both; }')).length, 1);
  assert.equal(findPaneEntranceAnimations(css('[role="tabpanel"] { animation-name: fade-in; }')).length, 1);
});

test('accepts an animation reset and state-driven motion', () => {
  assert.deepEqual(findPaneEntranceAnimations(css('.product-settings-pane { animation: none; }')), []);
  assert.deepEqual(findPaneEntranceAnimations(css('.t-review-detail.is-send-entering { animation: enter 350ms both; }')), []);
});

test('flags a single-quoted tab panel too', () => {
  assert.equal(findTabPanelsWithoutHidden(tsx(`<div role='tabpanel'>x</div>`)).length, 1);
});

test('reports a file it cannot parse instead of skipping it silently', () => {
  const issues = findPostPaintScrollResets([{ file: 'apps/web/src/broken.tsx', source: 'const x = ' }]);
  assert.equal(issues.length, 1);
  assert.ok(issues[0].unparsed);
});

test('requires a base rule that forces hidden off', () => {
  assert.deepEqual(findMissingHiddenRule(css('[hidden] { display: none !important; }')), []);
  assert.equal(findMissingHiddenRule(css('[hidden] { display: none; }')).length, 1);
  assert.equal(findMissingHiddenRule(css('.ws-toolpane[hidden] { display: none !important; }')).length, 1);
});

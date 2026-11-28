'use strict';

const assert = require('assert');
const { HelixState, ensureTrailingNewline } = require('./engine.js');
const { LESSONS } = require('./lessons.js');

console.log(`Testing ${LESSONS.length} Helix Trainer lessons against HelixState engine...`);

let passed = 0;
for (const lesson of LESSONS) {
  const hx = new HelixState(lesson.initialText, {
    filename: lesson.filename,
    commentPrefix: lesson.commentPrefix || '//',
  });

  if (lesson.initialCursor) {
    const lines = hx.getLines();
    const pos = hx.lineColToPos(lesson.initialCursor.line, lesson.initialCursor.col, lines);
    hx.selections = [{ anchor: pos, head: pos }];
    hx.primaryIndex = 0;
  }

  for (const k of lesson.solutionKeys) {
    hx.handleKey(k);
  }

  const expected = ensureTrailingNewline(lesson.targetText);
  if (hx.text !== expected) {
    console.error(`\n[FAIL] Lesson ${lesson.id} (${lesson.title})`);
    console.error('Expected:\n' + JSON.stringify(expected));
    console.error('Actual:\n' + JSON.stringify(hx.text));
    process.exit(1);
  }

  assert.strictEqual(
    hx.mode,
    'normal',
    `Lesson ${lesson.id} ended in mode '${hx.mode}' instead of 'normal'`
  );

  if (lesson.requireSave) {
    assert.strictEqual(hx.isDirty, false, `Lesson ${lesson.id} expected saved buffer`);
    assert.ok(hx.lastSavedCount > 0, `Lesson ${lesson.id} expected lastSavedCount > 0`);
  }

  if (lesson.solutionKeys.length > lesson.par) {
    console.warn(
      `[NOTE] Lesson ${lesson.id}: solutionKeys length (${lesson.solutionKeys.length}) > par (${lesson.par}) — adjusting or checking!`
    );
  }

  passed++;
  console.log(
    `  ✓ ${lesson.id.padEnd(4)} ${lesson.title.padEnd(44)} (${lesson.solutionKeys.length} keys, par ${lesson.par})`
  );
}

console.log(`\nAll ${passed}/${LESSONS.length} lessons solved cleanly!`);

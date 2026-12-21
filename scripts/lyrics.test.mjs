import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countWords } from './lyrics.mjs';

test('counts words, leaving out everyday words and sung fillers', () => {
  assert.deepEqual(countWords('Snow is falling, snow is falling\nOoh, all around me, oh the snow'), { snow: 3, falling: 2, around: 1 });
});

test('drops section tags, timestamps and contractions', () => {
  assert.deepEqual(countWords("[Chorus]\n[00:12.34] Don't you cry, I'm coming home\nI’m coming home"), { coming: 2, home: 2, cry: 1 });
});

test('folds accents and keeps only the top words', () => {
  assert.deepEqual(countWords('Noël Noël Noël bells bells sleigh', 2), { noel: 3, bells: 2 });
  assert.deepEqual(countWords(''), {});
  assert.deepEqual(countWords(null), {});
});

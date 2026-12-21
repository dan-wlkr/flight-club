// Tests for the link-preview description. Run: node --test scripts/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { weekOf, shareDescription, withShareDescription } from './share.mjs';

const t = (at) => ({ at });

test('counts weeks like the site', () => {
  assert.equal(weekOf([t('2026-07-29T09:00:00Z')]), 1);
  assert.equal(weekOf([t('2026-07-29T09:00:00Z'), t('2026-08-04T09:00:00Z')]), 1);     // 6 days in
  assert.equal(weekOf([t('2026-07-29T09:00:00Z'), t('2026-08-05T09:00:00Z')]), 2);     // 7 days in
  assert.equal(weekOf([]), null);
  assert.equal(weekOf([{ at: 'not a date' }]), null);
});

test('matches the masthead, or the plain line without a week', () => {
  assert.equal(shareDescription(17, 102), 'Week 17 | Songs #1 to #102');
  assert.equal(shareDescription(null, 0), 'A shared playlist');
});

test('rewrites only the og:description tag', () => {
  const html = '<meta name="description" content="Keep me">\n<meta property="og:description" content="Old text">\n';
  const out = withShareDescription(html, [t('2026-07-29T09:00:00Z'), t('2026-11-19T09:00:00Z')]);
  assert.equal(out, '<meta name="description" content="Keep me">\n<meta property="og:description" content="Week 17 | Songs #1 to #2">\n');
  assert.equal(withShareDescription('<p>no tag</p>', []), '<p>no tag</p>');
});

test('a kick takes the week\'s place', () => {
  const html = '<meta property="og:description" content="Old text">';
  assert.equal(withShareDescription(html, [t('2026-12-01T09:00:00Z'), t('2026-12-20T09:00:00Z')], 'Christmas'), '<meta property="og:description" content="Christmas | Songs #1 to #2">');
});

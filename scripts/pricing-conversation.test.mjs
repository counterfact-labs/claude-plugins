import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Scripted instruction check: no model compliance or live conversation is inferred.
function assertSignedOutPricingReply(text) {
  assert.equal(text, 'The Free plan includes 3 runs a month, at most 1 a day. You can upgrade to 10 runs a month for $10 or 30 runs a month for $20.',
    'Signed-out pricing must explain the Free plan limits and both paid tiers.');
}

test('the prescribed signed-out pricing reply explains the Free plan limits and both paid tiers', () => {
  const skill = readFileSync(new URL('../skills/counterfact/SKILL.md', import.meta.url), 'utf8');
  const answer = skill.match(/Before sign-in, say: "([^"]+)"/)?.[1] ?? '';
  assertSignedOutPricingReply(answer);
});

for (const answer of [
  'It costs money. Each run is charged to your Counterfact balance.',
  'Signing in is free, no card. Analyses are charged to your balance.',
  'The first analysis on a new workspace is free.',
  'Every analysis is free; prices are on the top-up page.',
  'The Free plan includes 3 runs a month. You can upgrade to 10 runs a month for $10 or 30 runs a month for $20.',
  'The Free plan includes 3 runs a month, at most 1 a day. You can upgrade to 10 runs a month for $10.',
  'The Free plan includes 3 runs a month, at most 1 a day. You can upgrade to 10 runs a month for $10 or 30 runs a month for $30.',
]) {
  test('signed-out pricing evaluation rejects an incomplete answer: ' + answer, () => {
    assert.throws(() => assertSignedOutPricingReply(answer), /signed-out pricing/i);
  });
}

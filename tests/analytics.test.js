import assert from 'node:assert/strict';
import test from 'node:test';
import { workspaceAnalytics } from '../server/analytics.js';

const models = [{ id: 'groq', label: 'GPT-OSS-20B' }, { id: 'azure', label: 'ChatGPT' }];
const now = new Date('2026-12-07T14:00:00Z');
const day = value => value + 'T12:00:00Z';
const mock = turns => ({
  list: () => [{ id: '1' }, { id: '2' }],
  get: id => ({ turns: id === '1' ? turns : [] }),
});

test('analytics filters by UTC date and keeps unknown measurements out of averages', () => {
  const store = mock([
    { created_at: day('2026-11-30'), provider: 'groq', calls: [{ total_tokens: 50, seconds: 1 }], asked: [] },
    { created_at: day('2026-12-01'), provider: 'groq', calls: [{ total_tokens: null, seconds: 2 }], asked: [{}], action: 'clarify' },
    { created_at: day('2026-12-07'), provider: 'azure', calls: [{ total_tokens: 100, seconds: 4 }], asked: [], action: 'answer' },
    { created_at: day('2026-12-07'), provider: 'azure', calls: [], asked: [], action: 'answer' },
  ]);
  const recent = workspaceAnalytics(store, models, '7d', now);
  assert.equal(recent.conversations, 1);
  assert.equal(recent.prompts, 3);
  assert.equal(recent.direct, 2);
  assert.equal(recent.clarified, 1);
  assert.equal(recent.pending, 1);
  assert.equal(recent.averageSeconds, 3);
  assert.equal(recent.averageTokens, 100);
  assert.equal(recent.tokenCoverage, 1);
  assert.deepEqual(recent.modelUsage.map(model => model.turns), [1, 1, 1]);
  assert.deepEqual(recent.activity[0], { date: '2026-12-01', direct: 0, clarified: 1 });
  assert.deepEqual(recent.activity.at(-1), { date: '2026-12-07', direct: 2, clarified: 0 });
  assert.equal(workspaceAnalytics(store, models, '30d', now).prompts, 4);
});

test('all-time analytics preserve the existing response fields and use paired evaluation scores', () => {
  const store = mock([
    { created_at: day('2025-12-01'), provider: 'groq', calls: [], asked: [], feedback: { rating: 5 } },
    { created_at: day('2026-12-06'), provider: 'azure', calls: [{ seconds: 2 }], asked: [{}], baseline: 'Normal',
      feedback: { rating: 3, preference: 'Enhanced' }, evaluation: { adaptive_score: 85, baseline_score: 60 } },
  ]);
  const data = workspaceAnalytics(store, models, 'all', now);
  assert.equal(data.conversations, 2);
  assert.equal(data.activeConversations, 1);
  assert.equal(data.prompts, 2);
  assert.deepEqual(data.models, { 'GPT-OSS-20B': 1, 'ChatGPT': 1 });
  assert.equal(data.compared, 1);
  assert.equal(data.rated, 2);
  assert.equal(data.evaluated, 1);
  assert.equal(data.averageRating, 4);
  assert.equal(data.preferredEnhanced, 1);
  assert.equal(data.averageEnhancedScore, 85);
  assert.equal(data.averageNormalScore, 60);
  assert.equal(data.averageTokens, null);
  assert.equal(data.activity.length, 12);
  assert.deepEqual(data.activity.at(-1), { date: '2026-12', direct: 0, clarified: 1 });
});

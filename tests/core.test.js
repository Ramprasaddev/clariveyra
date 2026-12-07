import test from 'node:test';
import assert from 'node:assert/strict';
import { engine, parse, compact, totals } from '../server/core.js';
import { configuration, provider } from '../server/provider.js';

const answer = JSON.stringify({ action: 'answer', answer: 'Done' });
const role = { type: 'single_select', text: 'Target role?', options: ['Engineering', 'Sales', 'Support'] };
const skills = { type: 'multi_select', text: 'Skills?', options: ['Python', 'SQL', 'Angular'] };
const free = { type: 'text', text: 'Experience?', options: [] };
const clarification = (...questions) => JSON.stringify({ action: 'clarify', reason: 'These details change the result.', questions });
const scripted = (...outputs) => engine(async (messages, stage, structured, calls, model) => {
  calls.push({ stage, provider: model, input: messages.at(-1).content, structured });
  assert.ok(outputs.length, 'Unexpected provider call: ' + stage);
  return outputs.shift();
});

test('greeting answers locally without calling a model', async () => {
  const turn = await scripted().start('Hi', []);
  assert.equal(turn.decision, 'DIRECT');
  assert.deepEqual(turn.calls, []);
});

test('direct and assumption-based outputs return the deliverable', async () => {
  const direct = await scripted(answer).start('Explain overfitting', []);
  assert.equal(direct.answer, 'Done');
  assert.equal(direct.decision, 'DIRECT');
  const assumed = await scripted('{"action":"assume_and_answer","answer":"Use SQLite for a small local app."}').start('Database options', []);
  assert.equal(assumed.decision, 'ASSUME_AND_ANSWER');
  assert.deepEqual(assumed.questions, []);
});

test('normalizes option objects and removes duplicates and reserved choices', () => {
  const decision = parse(clarification({ ...role, options: [{ label: 'Engineering' }, 'engineering', 'Sales', 'Support', 'Other', 'Skip'] }));
  assert.equal(decision.questions[0].type, 'single_select');
  assert.equal(decision.questions[0].allowCustom, true);
  assert.deepEqual(decision.questions[0].options.map(option => option.toLowerCase()), ['engineering', 'sales', 'support']);
});

test('question cap and question deduplication', () => {
  const output = clarification(role, { ...free, text: 'target role' }, ...Array.from({ length: 6 }, (_, i) => ({ ...free, text: 'Question ' + i })));
  const decision = parse(output);
  assert.equal(decision.questions.length, 4);
  assert.equal(decision.questions[1].text, 'Question 0');
});

test('malformed MCQ triggers one repair, preserving selectable choices', async () => {
  const turn = await scripted(clarification({ ...role, options: [] }), clarification(role)).start('Resume', []);
  assert.equal(turn.questions[0].type, 'single_select');
  assert.deepEqual(turn.calls.map(call => call.stage), ['adaptive', 'repair']);
  assert.equal(turn.calls[0].validation_error, 'Missing choice options');
});

test('invalid JSON and failed repair fall back to a complete answer', async () => {
  const turn = await scripted('invalid json', '{"action":"clarify","questions":[]}', 'Fallback').start('Plan a project', []);
  assert.equal(turn.answer, 'Fallback');
  assert.equal(turn.decision, 'ASSUME_AND_ANSWER');
  assert.deepEqual(turn.calls.map(call => call.stage), ['adaptive', 'repair', 'final']);
});

test('partial answers are reassessed, persist as read-only cards and use the pinned model', async () => {
  const ai = scripted(clarification(role, skills, free), answer);
  const first = await ai.start('Create a resume', [], 'azure');
  const next = await ai.advance(first, { 2: { choices: ['Python', 'SQL', 'Python', 'invalid'], custom: 'Testing' } }, false);
  assert.equal(next.answer, 'Done');
  assert.deepEqual(next.answers, { 'Skills?': 'Python, SQL, Testing' });
  assert.deepEqual(next.cards[0].submitted, { 1: null, 2: 'Python, SQL, Testing', 3: null });
  assert.deepEqual(next.skipped, ['Target role?', 'Experience?']);
  assert.ok(next.calls.every(call => call.provider === 'azure'));
  assert.match(next.calls.at(-1).input, /Python, SQL, Testing/);
});

test('one critical new follow-up is permitted, while asked questions are excluded', async () => {
  const company = { ...free, text: 'Which company?' };
  const ai = scripted(clarification(role, skills), clarification(role, skills, company), 'Final');
  const first = await ai.start('Resume', []);
  const next = await ai.advance(first, { 1: { choices: ['Engineering'] } }, false);
  assert.deepEqual(next.questions.map(q => [q.id, q.text]), [['3', 'Which company?']]);
  const final = await ai.advance(next, { 3: { custom: 'Example' } }, false);
  assert.equal(final.answer, 'Final');
  assert.equal(final.cards.length, 2);
  assert.deepEqual(final.skipped, ['Skills?']);
});

test('skip all immediately produces a final answer and ignores incoming values', async () => {
  const ai = scripted(clarification(role), 'Final');
  const first = await ai.start('Resume', []);
  const turn = await ai.advance(first, { 1: { choices: ['Engineering'] } }, true);
  assert.equal(turn.answer, 'Final');
  assert.deepEqual(turn.answers, {});
  assert.equal(turn.cards[0].submitted[1], null);
  assert.deepEqual(turn.calls.map(call => call.stage), ['adaptive', 'final']);
});

test('comparison uses the same provider with pre-clarification context', async () => {
  const ai = scripted(clarification(role), answer, 'Normal', '{"adaptive_score":90,"baseline_score":80,"explanation":"Coverage","limitations":"Advisory"}');
  const turn = await ai.start('Resume', [], 'groq');
  const final = await ai.advance(turn, { 1: { choices: ['Engineering'] } }, false);
  const evaluated = await ai.evaluate(await ai.baseline(final));
  assert.equal(evaluated.baseline_calls[0].input, 'Resume');
  assert.equal(evaluated.baseline_calls[0].provider, 'groq');
  assert.equal(evaluated.evaluation_calls[0].provider, 'azure');
  assert.equal(evaluated.evaluation.baseline_score, 80);
});

test('context snippets are bounded and reject system messages', () => {
  assert.equal(compact([{ role: 'assistant', content: 'x'.repeat(9000) }])[0].content.length, 700);
  assert.deepEqual(compact([null, { role: 'system', content: 'bad' }]), []);
});

test('model availability uses both providers and supports existing Groq environment keys', async () => {
  const { publicConfig } = configuration({ API_KEY: 'secret', DEFAULT_PROVIDER: 'azure' });
  assert.equal(publicConfig.defaultProvider, 'groq');
  assert.deepEqual(publicConfig.models.map(model => [model.id, model.available]), [['azure', false], ['groq', true]]);
  assert.doesNotMatch(JSON.stringify(publicConfig), /secret/);
  await assert.rejects(provider({})([], 'baseline', false, []), /unavailable/);
});

test('provider routes Azure to its deployment and records usage and truncation', async () => {
  const calls = [];
  await provider({ AZURE_API_KEY: 'fake', AZURE_BASE_URL: 'https://example.invalid/openai/v1/', AZURE_MODEL: 'deployment', AZURE_INPUT_PRICE: '1', AZURE_OUTPUT_PRICE: '2' }, async (url, req) => {
    assert.equal(url, 'https://example.invalid/openai/v1/chat/completions');
    assert.equal(req.headers['api-key'], 'fake');
    assert.equal(JSON.parse(req.body).model, 'deployment');
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' }, finish_reason: 'length' }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } }) };
  })([], 'adaptive', true, calls, 'azure');
  assert.equal(calls[0].cost_usd, 0.00005);
  assert.equal(totals(calls).truncated, true);
  assert.equal(totals([{ cost_usd: null }]).cost_usd, null);
});

test('provider passes cancellation, reports timeout and omits potentially sensitive upstream text', async () => {
  const calls = [];
  const controller = new AbortController();
  await assert.rejects(provider({ API_KEY: 'fake' }, async (_, req) => {
    assert.ok(req.signal instanceof AbortSignal);
    throw new DOMException('sensitive connection details', 'TimeoutError');
  })([], 'baseline', false, calls, 'groq', controller.signal), /timed out/);
  assert.doesNotMatch(JSON.stringify(calls), /sensitive/);
});

const acceptance = [
  ['What is overfitting?', 'answer'], ['Create a professional resume for me', 'clarify'],
  ['Build an AI agent for my company', 'clarify'], ['Recommend a database for my application', 'clarify'],
  ['Write Python code to reverse a string', 'answer'], ['Create a 7-day Python roadmap for a beginner with two hours daily', 'answer'],
  ['Build a Gmail reply agent in Python with human approval', 'answer'], ['I want to learn AI', 'clarify'],
  ['Recommend a laptop', 'clarify'], ['Explain machine learning using a real-world example', 'answer'],
  ['Create a business plan', 'clarify'],
];
test('mock fixtures cover the acceptance routing for both models', async () => {
  const ai = engine(provider({ MOCK_MODE: 'true' }));
  for (const model of ['groq', 'azure']) {
    for (const [prompt, action] of acceptance) {
      const turn = await ai.start(prompt, [], model);
      assert.equal(turn.action, action, prompt);
      assert.equal(turn.calls[0].provider, model);
      if (action === 'clarify') assert.ok(turn.questions.length > 0 && turn.questions.length <= 4, prompt);
    }
  }
});

test('context retains older relevant user facts ahead of the latest turns', () => {
  const history = [
    { role: 'user', content: 'Project Sequoia uses PostgreSQL.' },
    { role: 'assistant', content: 'Sequoia might use Redis.' },
    ...Array.from({ length: 8 }, (_, i) => ({ role: 'user', content: 'Unrelated note ' + i })),
  ];
  const context = compact(history, 'Propose a migration plan for Sequoia');
  assert.equal(context[0].content, 'Project Sequoia uses PostgreSQL.');
  assert.ok(context.every(message => !message.content.includes('Redis')));
});

test('provider streaming preserves text, finish status and usage across split chunks', async () => {
  const calls = [];
  const received = [];
  const events = [
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\r\n\r\n',
    'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":2,"total_tokens":4}}\n\n',
    'data: [DONE]\n\n',
  ].join('');
  const run = provider({ API_KEY: 'fake' }, async (_, request) => {
    const options = JSON.parse(request.body);
    assert.equal(options.stream, true);
    assert.equal(options.stream_options.include_usage, true);
    const encoder = new TextEncoder();
    return {
      ok: true,
      body: new ReadableStream({
        start(controller) {
          for (const chunk of [events.slice(0, 11), events.slice(11, 65), events.slice(65)]) controller.enqueue(encoder.encode(chunk));
          controller.close();
        },
      }),
    };
  });
  const text = await run([], 'final', false, calls, 'groq', undefined, chunk => received.push(chunk));
  assert.equal(text, 'Hello');
  assert.deepEqual(received, ['Hel', 'lo']);
  assert.equal(calls[0].total_tokens, 4);
  assert.equal(calls[0].finish_reason, 'stop');
});

test('numeric clarification accepts zero and preserves the submitted details', async () => {
  const ai = scripted(clarification({ ...free, type: 'number', text: 'How many failures?' }), answer);
  const turn = await ai.start('Run a retrospective', []);
  const final = await ai.advance(turn, { 1: { custom: '0' } }, false);
  assert.equal(final.answers['How many failures?'], '0');
  assert.deepEqual(final.cards[0].details[1], { choices: [], custom: '0' });
});

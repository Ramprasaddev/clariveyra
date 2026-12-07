import assert from 'node:assert/strict';
import { engine } from '../server/core.js';
import { configuration, provider } from '../server/provider.js';

const { providers, publicConfig } = configuration(process.env);
assert.equal(publicConfig.mock, false, 'Disable mock mode to test live models.');
const ai = engine(provider());
let failed = false;
for (const model of publicConfig.models) {
  const spec = providers[model.id];
  const hostname = spec.url && new URL(spec.url).hostname;
  const official = model.id === 'groq' ? hostname === 'api.groq.com' : /[.](openai[.]azure[.]com|cognitiveservices[.]azure[.]com|services[.]ai[.]azure[.]com)$/.test(hostname);
  if (!model.available || !official) {
    console.log(model.label + ': skipped (needs a configured first-party endpoint)');
    failed = true;
    continue;
  }
  try {
    const direct = await ai.start('What is overfitting? Explain in two sentences.', [], model.id);
    assert.ok(direct.action === 'answer' && /overfit|training|generaliz/i.test(direct.answer), 'Expected a direct explanation.');
    console.log(model.label + ': direct answer passed');
    const pending = await ai.start('Build an AI agent for my company.', [], model.id);
    assert.ok(pending.action === 'clarify' && pending.questions.some(q => q.options.length >= 3), 'Expected selectable questions.');
    console.log(model.label + ': clarification with selectable options passed (' + pending.questions.length + ' questions)');
    const selectable = pending.questions.find(q => q.options.length >= 3);
    const result = await ai.advance(pending, { [selectable.id]: { choices: [selectable.options[0]] } }, false);
        const final = result.action === 'clarify' ? await ai.advance(result, {}, true) : result;
    let streamed = '';
    const skipped = await ai.advance(pending, {}, true, undefined, chunk => { streamed += chunk; });
    assert.ok(streamed && skipped.answer === streamed, 'Expected a streamed final answer after Skip all.');
    console.log(model.label + ': streamed Skip all answer passed');
    assert.ok(final.action === 'answer' && final.answer.length > 20, 'Expected a final answer after clarification.');
    assert.equal(final.provider, model.id);
    console.log(model.label + ': partial clarification and final answer passed');
  } catch (error) {
    // Print fixed diagnostics only. An assertion or upstream payload may contain response text.
    console.error(model.label + ': ' + (error.name === 'AssertionError' ? error.message.split('\n')[0] : error.message));
    failed = true;
  }
}
process.exitCode = Number(failed);

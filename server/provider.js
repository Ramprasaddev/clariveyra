import { readCompletionStream } from './stream.js';

const azureLabel = 'ChatGPT · GPT-4.1 mini';
const groqLabel = 'GPT-OSS-20B';

export class ProviderError extends Error {
  constructor(message, status = 502, structuredOutput = false) {
    super(message);
    this.status = status;
    this.structuredOutput = structuredOutput;
  }
}

function endpoint(base) {
  try {
    const url = new URL(base);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
      ? url.href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '') + '/chat/completions'
      : null;
  } catch {
    return null;
  }
}

export function configuration(env) {
  const mock = (env.MOCK_MODE ?? env.MOCK) === 'true';
  const providers = {
    azure: { label: azureLabel, model: env.AZURE_MODEL?.trim() || 'gpt-4.1-mini', key: env.AZURE_API_KEY?.trim(), url: endpoint(env.AZURE_BASE_URL), input: env.AZURE_INPUT_PRICE, output: env.AZURE_OUTPUT_PRICE },
    groq: { label: groqLabel, model: (env.GROQ_MODEL ?? env.MODEL)?.trim() || 'openai/gpt-oss-20b', key: (env.GROQ_API_KEY ?? env.API_KEY)?.trim(), url: endpoint(env.GROQ_BASE_URL ?? env.BASE_URL ?? 'https://api.groq.com/openai/v1'), input: env.GROQ_INPUT_PRICE ?? env.INPUT_PRICE, output: env.GROQ_OUTPUT_PRICE ?? env.OUTPUT_PRICE },
  };
  const models = Object.entries(providers).map(([id, spec]) => ({
    id, label: spec.label, model: spec.model, available: mock || Boolean(spec.key && spec.url),
    unavailableReason: !spec.key ? 'Missing API key' : !spec.url ? 'Configure an HTTPS base URL' : '',
  }));
  const defaultProvider = models.find(m => m.id === (env.DEFAULT_PROVIDER || 'groq') && m.available)?.id ?? models.find(m => m.available)?.id ?? null;
  return { providers, publicConfig: { models, defaultProvider, mock, evaluator: models[0].available, autoEvaluation: env.ENABLE_AUTO_EVALUATION === 'true' && models[0].available } };
}

function mockResponse(messages, stage, structured) {
  if (stage === 'evaluation') return JSON.stringify({ adaptive_score: 80, baseline_score: 70, explanation: 'Mock evaluation', limitations: 'Scores are simulated.' });
  const prompt = messages.findLast(message => message.role === 'user')?.content ?? '';
  const single = (text, options) => ({ type: 'single_select', text, options });
  const multi = (text, options) => ({ type: 'multi_select', text, options });
  const free = (text, type = 'text') => ({ type, text, options: [] });
  let questions = [];
  if (/resume/i.test(prompt)) questions = [free('What role are you targeting?'), single('How much relevant experience do you have?', ['Starting out', 'One to three years', 'Four or more years']), free('Which skills or accomplishments should the resume highlight?')];
  if (/agent for my company/i.test(prompt)) questions = [
    single('What workflow should the agent handle?', ['Email management', 'Customer support', 'Sales operations', 'Internal knowledge']),
    single('What should the agent be allowed to do?', ['Recommend actions', 'Draft actions for human approval', 'Execute approved actions']),
    multi('Which systems should it connect to?', ['Email', 'CRM', 'Internal documents']),
  ];
  if (/recommend a database/i.test(prompt)) questions = [single('What kind of data will you store?', ['Relational business data', 'Documents', 'Events or time series'])];
  if (/recommend a laptop/i.test(prompt)) questions = [free('What is your approximate budget?', 'number'), single('What will you primarily use it for?', ['School or office', 'Software development', 'Gaming', 'Creative work'])];
  if (/i want to learn ai/i.test(prompt)) questions = [single('How much programming experience do you have?', ['None yet', 'Some scripting', 'Professional experience']), free('What would you like to build or learn?')];
  if (/create a business plan/i.test(prompt)) questions = [free('What kind of business are you planning?'), single('Who will read the plan?', ['Internal team', 'Investors', 'Lenders'])];
  const facts = prompt.match(/\n\nConfirmed answers: (.*)/)?.[1];
  const answer = facts && facts !== '{}' ? 'Mock answer using your confirmed details: ' + Object.values(JSON.parse(facts)).join('; ') : 'Mock answer for: ' + prompt.split('\n\nConfirmed answers:')[0];
  if (!structured) return answer;
  if (questions.length && !facts) return JSON.stringify({ action: 'clarify', reason: 'These details will help tailor the result.', questions });
  return JSON.stringify({ action: 'answer', answer, questions: [] });
}

export function provider(env = process.env, fetcher = fetch) {
  const { providers, publicConfig } = configuration(env);
  return async (messages, stage, structured, calls, id = stage === 'evaluation' ? 'azure' : 'groq', signal, onDelta) => {
    const spec = Object.hasOwn(providers, id) ? providers[id] : null;
    const start = performance.now();
    const record = { stage, provider: id, model: spec?.model, input_tokens: null, output_tokens: null, total_tokens: null, cost_usd: null };
    try {
      if (publicConfig.mock) {
        Object.assign(record, { input_tokens: 0, output_tokens: 0, total_tokens: 0, cost_usd: 0, finish_reason: 'stop', mock: true });
        const result = mockResponse(messages, stage, structured);
        if (!structured) onDelta?.(result);
        return result;
      }
      if (!spec?.key || !spec.url) throw new ProviderError('The selected model is unavailable. Check its server configuration.', 503);
      const streaming = !structured && Boolean(onDelta);
      const timeout = AbortSignal.timeout(90000);
      const response = await fetcher(spec.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(id === 'azure' ? { 'api-key': spec.key } : { Authorization: 'Bearer ' + spec.key }) },
        body: JSON.stringify({ model: spec.model, messages, ...(structured ? { response_format: { type: 'json_object' } } : {}), ...(streaming ? { stream: true, stream_options: { include_usage: true } } : {}) }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) throw new ProviderError(spec.label + ' returned HTTP ' + response.status + '.', response.status === 429 ? 429 : 502, structured && response.status === 400);
      let choice;
      let usage;
      if (streaming) {
        ({ choice, usage } = await readCompletionStream(response.body, onDelta));
      } else {
        const data = await response.json();
        choice = data.choices?.[0];
        usage = data.usage;
      }
      Object.assign(record, { finish_reason: choice?.finish_reason, input_tokens: usage?.prompt_tokens ?? null, output_tokens: usage?.completion_tokens ?? null, total_tokens: usage?.total_tokens ?? null, reasoning_tokens: usage?.completion_tokens_details?.reasoning_tokens ?? null });
      if (Number.isFinite(usage?.prompt_tokens) && Number.isFinite(usage?.completion_tokens) && [spec.input, spec.output].every(price => price?.trim() && Number.isFinite(Number(price)) && Number(price) >= 0)) {
        record.cost_usd = (usage.prompt_tokens * Number(spec.input) + usage.completion_tokens * Number(spec.output)) / 1e6;
      }
      if (!choice?.message?.content?.trim()) throw new ProviderError('The provider returned an empty response.', 502, structured && choice?.finish_reason === 'length');
      return choice.message.content;
    } catch (error) {
      const safe = error instanceof ProviderError ? error : new ProviderError(signal?.aborted ? 'Generation stopped.' : error?.name === 'TimeoutError' ? 'The model request timed out.' : 'Could not reach the selected model.', signal?.aborted ? 499 : error?.name === 'TimeoutError' ? 504 : 502);
      record.error = safe.message;
      throw safe;
    } finally {
      record.seconds = (performance.now() - start) / 1000;
      calls.push(record);
    }
  };
}

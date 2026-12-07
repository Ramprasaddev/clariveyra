import express from 'express';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { engine } from './core.js';
import { configuration, provider, ProviderError } from './provider.js';
import { database } from './database.js';
import { workspaceAnalytics } from './analytics.js';

class RequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function promptFrom(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 16000) throw new RequestError('Enter a message of 1 to 16,000 characters.');
  return value.trim();
}

function historyFrom(turns) {
  return turns.slice(-24).flatMap(turn => {
    const facts = Object.entries(turn.answers).map(([question, value]) => question + ' ' + value).join('\n');
    return [
      { role: 'user', content: turn.prompt + (facts ? '\nConfirmed clarification:\n' + facts : '') },
      { role: 'assistant', content: turn.answer },
    ];
  });
}

export function createApp({ env = process.env, fetcher = fetch, store = database(env.DATABASE_PATH || './data/clarifyai.db') } = {}) {
  const app = express();
  const ai = engine(provider(env, fetcher));
  const { publicConfig } = configuration(env);
  const busy = new Set();
  const generationRequests = [];
  app.disable('x-powered-by');
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // The local workspace shares one database and protects it from cross-origin requests.
    const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'];
    let origin;
    try { if (req.get('origin')) origin = new URL(req.get('origin')); } catch { return next(new RequestError('Invalid request origin.', 403)); }
    if (!loopback.includes(req.hostname) || (origin && !loopback.includes(origin.hostname))) return next(new RequestError('Open ClariVeyra from localhost.', 403));
    next();
  });
  app.use(express.json({ limit: '256kb' }));
  app.get('/api/config', (_, res) => res.json(publicConfig));
  app.get('/api/conversations', (req, res) => res.json(store.list(typeof req.query.q === 'string' ? req.query.q.slice(0, 160) : '')));
  app.post('/api/conversations', (_, res) => res.status(201).json(store.create()));
  app.get('/api/analytics', (req, res) => {
    const period = ['7d', '30d', 'all'].includes(req.query.period) ? req.query.period : 'all';
    res.json(workspaceAnalytics(store, publicConfig.models, period));
  });
  app.param('id', (req, _, next, id) => {
    req.chat = store.get(id);
    next(req.chat ? undefined : new RequestError('Conversation not found.', 404));
  });
  app.get('/api/conversations/:id', (req, res) => res.json(req.chat));
  app.patch('/api/conversations/:id', (req, res) => {
    if (busy.has(req.chat.id)) throw new RequestError('Generation is in progress.', 409);
    const title = req.body?.title;
    if (typeof title !== 'string' || !title.trim() || title.length > 120) throw new RequestError('Enter a title of 1 to 120 characters.');
    res.json(store.rename(req.chat.id, title.trim()));
  });
  app.delete('/api/conversations/:id', (req, res) => {
    if (busy.has(req.chat.id)) throw new RequestError('Generation is in progress.', 409);
    store.delete(req.chat.id);
    res.sendStatus(204);
  });

  const generate = operation => async (req, res) => {
    if (busy.has(req.chat.id)) throw new RequestError('Generation is already in progress.', 409);
    const cutoff = Date.now() - 60000;
    while (generationRequests.length && generationRequests[0] <= cutoff) generationRequests.shift();
    if (generationRequests.length >= 30) throw new RequestError('Too many generation requests. Try again in a minute.', 429);
    generationRequests.push(Date.now());
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const stream = req.get('accept') === 'application/x-ndjson';
    const write = event => res.write(JSON.stringify(event) + '\n');
    const onDelta = stream ? content => {
      if (controller.signal.aborted) return;
      if (!res.headersSent) res.type('application/x-ndjson');
      write({ content });
    } : undefined;
    busy.add(req.chat.id);
    try {
      const { turn, replaceId } = await operation(req, controller.signal, onDelta);
      if (controller.signal.aborted) return;
      const elapsed = (turn.action === 'answer' ? turn.elapsed_seconds : undefined) ?? (Date.now() - Date.parse(turn.created_at)) / 1000;
      const chat = store.save(req.chat, { ...turn, elapsed_seconds: turn.action === 'answer' ? elapsed : undefined }, replaceId);
      if (!res.headersSent) res.json(chat);
      else {
        write({ chat });
        res.end();
      }
    } catch (error) {
      if (!res.headersSent) throw error;
      if (!controller.signal.aborted) {
        write({ error: error instanceof ProviderError ? error.message : 'The server could not complete the request.' });
        res.end();
      }
    } finally {
      busy.delete(req.chat.id);
    }
  };

  app.post('/api/conversations/:id/turns', generate(async (req, signal, onDelta) => {
    const prompt = promptFrom(req.body?.prompt);
    const { turns } = req.chat;
    const replaceId = req.body?.replaceId;
    const latest = turns.at(-1);
    if (replaceId && replaceId !== latest?.id) throw new RequestError('Only the latest turn can be replaced.', 409);
    if (!replaceId && latest?.action === 'clarify') throw new RequestError('Finish or skip the pending clarification.', 409);
    const selected = req.body?.provider ?? publicConfig.defaultProvider;
    if (!publicConfig.models.some(model => model.id === selected && model.available)) throw new RequestError('Select a configured model.', 503);
    return { turn: await ai.start(prompt, historyFrom(replaceId ? turns.slice(0, -1) : turns), selected, signal, onDelta), replaceId };
  }));

  app.param('turnId', (req, _, next, turnId) => {
    req.turn = req.chat.turns.find(turn => turn.id === turnId);
    next(req.turn ? undefined : new RequestError('Turn not found.', 404));
  });
  const path = '/api/conversations/:id/turns/:turnId/';
  app.post(path + 'advance', generate(async (req, signal, onDelta) => {
    if (req.turn.action !== 'clarify') throw new RequestError('There are no pending questions.', 409);
    const values = req.body?.answers ?? {};
    if (typeof values !== 'object' || Array.isArray(values)) throw new RequestError('Invalid clarification answers.');
    return { turn: await ai.advance(req.turn, values, req.body?.skip === true, signal, onDelta), replaceId: req.turn.id };
  }));
  app.post(path + 'baseline', generate(async (req, signal) => {
    if (req.turn.action !== 'answer') throw new RequestError('Finish clarification before comparing.', 409);
    let turn = req.turn.baseline ? req.turn : await ai.baseline(req.turn, signal);
    if (publicConfig.autoEvaluation && !turn.evaluation) {
      try { turn = await ai.evaluate(turn, signal); } catch { /* Save the baseline even if the optional evaluator fails. */ }
    }
    return { turn, replaceId: req.turn.id };
  }));
  app.post(path + 'evaluate', generate(async (req, signal) => {
    if (!publicConfig.evaluator || !req.turn.baseline) throw new RequestError('Evaluation needs the Azure model and a comparison.');
    return { turn: req.turn.evaluation ? req.turn : await ai.evaluate(req.turn, signal), replaceId: req.turn.id };
  }));
  app.post(path + 'continue', generate(async (req, signal, onDelta) => {
    if (req.turn.calls.at(-1)?.finish_reason !== 'length') throw new RequestError('There is no truncated answer to continue.');
    return { turn: await ai.continue(req.turn, signal, onDelta), replaceId: req.turn.id };
  }));
  app.patch(path + 'feedback', (req, res) => {
    if (busy.has(req.chat.id)) throw new RequestError('Generation is in progress.', 409);
    const { reaction, rating, preference, comment } = req.body ?? {};
    if (![undefined, '', 'like', 'dislike'].includes(reaction) || (rating != null && (!Number.isInteger(rating) || rating < 1 || rating > 5)) ||
        ![undefined, '', 'Enhanced', 'Normal', 'Tie', 'Neither'].includes(preference) || (comment !== undefined && (typeof comment !== 'string' || comment.length > 2000))) {
      throw new RequestError('Invalid feedback.');
    }
    res.json(store.save(req.chat, { ...req.turn, feedback: { reaction, rating, preference, comment } }, req.turn.id));
  });

  app.use('/api', (_, __, next) => next(new RequestError('Endpoint not found.', 404)));
  const frontend = fileURLToPath(new URL('../dist/clariveyra/browser/', import.meta.url));
  app.use(express.static(frontend));
  app.get(/.*/, (_, res) => res.sendFile(resolve(frontend, 'index.html')));
  app.use((error, _, res, next) => {
    if (res.headersSent) return next(error);
    const known = error instanceof RequestError || error instanceof ProviderError;
    const status = known ? error.status : error.status === 413 ? 413 : error.status === 400 ? 400 : 500;
    if (status === 500) console.error('ClariVeyra request failed', error.code ?? error.name);
    res.status(status).json({ error: known ? error.message : status === 413 ? 'Request is too large.' : status === 400 ? 'Invalid request JSON.' : 'The server could not complete the request.' });
  });
  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !['127.0.0.1', '::1', 'localhost'].includes(host)) {
    throw Error('Configure a valid PORT and a loopback HOST for this single-user workspace.');
  }
  for (const key of ['MOCK', 'MOCK_MODE', 'ENABLE_AUTO_EVALUATION']) {
    if (process.env[key] && !['true', 'false'].includes(process.env[key])) throw Error('Set ' + key + ' to true or false.');
  }
  if (process.env.DEFAULT_PROVIDER && !['azure', 'groq'].includes(process.env.DEFAULT_PROVIDER)) throw Error('Set DEFAULT_PROVIDER to azure or groq.');
  createApp().listen(port, host, () => console.log('ClariVeyra ready on port ' + port));
}

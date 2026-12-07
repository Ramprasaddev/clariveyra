import { ChangeDetectorRef, Component, DestroyRef, inject, provideZonelessChangeDetection } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AnalyticsPage } from './analytics';
import { Marked, marked } from 'marked';
import highlighter from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import json from 'highlight.js/lib/languages/json';
import bash from 'highlight.js/lib/languages/bash';
import sql from 'highlight.js/lib/languages/sql';

for (const [language, grammar] of Object.entries({ javascript, typescript, python, json, bash, sql })) {
  highlighter.registerLanguage(language, grammar);
}

const markdownParser = new Marked({
  renderer: {
    html: () => '',
    image: ({ text }) => text.replace(/[&<>]/g, ''),
    code: ({ text, lang }) => {
      const language = lang?.split(/\s+/)[0] ?? '';
      const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const html = highlighter.getLanguage(language) ? highlighter.highlight(text, { language, ignoreIllegals: true }).value : escaped;
      return '<pre><code class="hljs">' + html + '</code></pre>';
    },
  },
});

type Question = { id: string; text: string; type: 'single_select' | 'multi_select' | 'text' | 'number'; options: string[]; allowCustom: boolean };
type Card = { reason?: string; questions: Question[]; submitted?: Record<string, string | null> };
type Metric = { model?: string; stage: string; input_tokens: number | null; output_tokens: number | null; total_tokens: number | null; seconds: number; cost_usd: number | null; finish_reason?: string };
type Feedback = { reaction?: string; rating?: number; preference?: string; comment?: string };
type Turn = {
  id: string; prompt: string; provider: string; action: 'answer' | 'clarify'; decision: string; answer: string;
  cards: Card[]; asked: Question[]; answers: Record<string, string>; calls: Metric[];
  baseline_calls: Metric[]; evaluation_calls: Metric[]; elapsed_seconds: number; baseline?: string;
  evaluation?: { adaptive_score: number; baseline_score: number; explanation: string; limitations: string }; feedback?: Feedback;
};
type Summary = { id: string; title: string; updated_at: string };
type Conversation = Summary & { turns: Turn[] };
type Model = { id: string; label: string; model: string; available: boolean; unavailableReason: string };
type Config = { models: Model[]; defaultProvider: string | null; mock: boolean; evaluator: boolean; autoEvaluation: boolean };
type AnswerDraft = { choices: string[]; custom: string | number | null; other: boolean; skipped: boolean };
type WorkspaceView = 'chat' | 'settings' | 'analytics';
type Theme = 'system' | 'light' | 'dark';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, FormsModule, AnalyticsPage],
  templateUrl: './app.html',
})
class App {
  chat: Conversation | null = null;
  summaries: Summary[] = [];
  config: Config | null = null;
  active = '';
  draft = '';
  search = '';
  matched: Summary[] | null = null;
  private searchSequence = 0;
  error = '';
  partial = '';
  menu = window.innerWidth > 720;
  view: WorkspaceView = 'chat';
  private readonly colorScheme = window.matchMedia('(prefers-color-scheme: dark)');
  theme = this.readTheme();
  readonly themes: { value: Theme; label: string }[] = [
    { value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' },
  ];
  busy = false;
  loading = false;
  metricsId = '';
  editing = '';
  answers: Record<string, AnswerDraft> = {};
  feedback: Record<string, Feedback> = {};
  controller: AbortController | null = null;
  retry: (() => Promise<void>) | null = null;
  renderCache = new Map<string, { html: string; blocks: string[] }>();
  readonly suggestions = ['Build an AI agent for my company', 'Create a professional resume for me', 'Create a 7-day Python roadmap for a beginner with two hours daily', 'Design a software architecture', 'Write Python code to reverse a string', 'Plan a project'];
  readonly groups = ['Today', 'Yesterday', 'Previous 7 days', 'Older'];
  readonly comparisonColumns: { key: 'input_tokens' | 'output_tokens' | 'total_tokens' | 'seconds' | 'cost_usd'; label: string }[] = [
    { key: 'input_tokens', label: 'Input tokens' }, { key: 'output_tokens', label: 'Output tokens' },
    { key: 'total_tokens', label: 'Total tokens' }, { key: 'seconds', label: 'API seconds' }, { key: 'cost_usd', label: 'Estimated USD' },
  ];
  private loadSequence = 0;
  private readonly changeDetector = inject(ChangeDetectorRef);

  constructor() {
    const onColorScheme = () => this.changeDetector.markForCheck();
    this.colorScheme.addEventListener('change', onColorScheme);
    inject(DestroyRef).onDestroy(() => this.colorScheme.removeEventListener('change', onColorScheme));
    this.initialize();
  }

  async initialize() {
    this.loading = true;
    try {
      const [config] = await Promise.all([this.request<Config>('config'), this.refreshList()]);
      this.config = config;
      const saved = localStorage.getItem('clarifyai.model');
      this.active = config.models.find(model => model.id === saved && model.available)?.id ?? config.defaultProvider ?? '';
      const previous = localStorage.getItem('clarifyai.chat');
      if (previous && this.summaries.some(item => item.id === previous)) await this.open(previous);
    } catch (error) {
      this.report(error);
    } finally {
      this.loading = false;
      this.changeDetector.markForCheck();
    }
  }

  get dark() { return this.theme === 'dark' || (this.theme === 'system' && this.colorScheme.matches); }

  private readTheme(): Theme {
    const saved = localStorage.getItem('clarifyai.theme');
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  }

  setTheme(theme: Theme) {
    this.theme = theme;
    localStorage.setItem('clarifyai.theme', theme);
  }

  showView(view: WorkspaceView) {
    this.view = view;
    if (window.innerWidth <= 720) this.menu = false;
    if (view === 'chat') this.scroll();
    else setTimeout(() => document.getElementById(view + '-title')?.focus());
  }

  get turns() { return this.chat?.turns ?? []; }
  get latest() { return this.chat?.turns.at(-1); }
  get pending() { return this.latest?.action === 'clarify'; }
  get visibleSummaries() {
    const query = this.search.trim().toLowerCase();
    return this.matched ?? this.summaries.filter(chat => chat.title.toLowerCase().includes(query));
  }

  async filterConversations(value: string) {
    this.search = value;
    this.matched = null;
    const sequence = ++this.searchSequence;
    const query = value.trim();
    if (!query) return;
    try {
      const results = await this.request<Summary[]>('conversations?q=' + encodeURIComponent(query));
      if (sequence === this.searchSequence) { this.matched = results; this.changeDetector.markForCheck(); }
    } catch (error) {
      if (sequence === this.searchSequence) this.report(error);
    }
  }

  async request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
    const response = await fetch('/api/' + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, signal,
    });
    if (response.status === 204) return undefined as T;
    const payload = await response.json();
    if (!response.ok) throw Error(payload.error ?? 'Request failed.');
    return payload;
  }

  async generate(path: string, body: unknown, signal: AbortSignal) {
    const response = await fetch('/api/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify(body), signal,
    });
    if (!response.headers.get('content-type')?.includes('application/x-ndjson') || !response.body) {
      const payload = await response.json();
      if (!response.ok) throw Error(payload.error ?? 'Request failed.');
      return payload as Conversation;
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += value;
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
          if (!line) continue;
          const event: { content?: string; chat?: Conversation; error?: string } = JSON.parse(line);
          if (event.error) throw Error(event.error);
          if (event.chat) return event.chat;
          if (event.content) {
            const follow = this.nearBottom();
            this.partial += event.content;
            this.changeDetector.markForCheck();
            if (follow) this.scroll();
          }
        }
      }
      throw Error('The connection closed before the answer finished.');
    } finally {
      await reader.cancel();
    }
  }

  report(error: unknown) {
    this.error = error instanceof Error ? error.message : 'Request failed.';
    this.changeDetector.markForCheck();
  }

  async refreshList() {
    this.summaries = await this.request<Summary[]>('conversations');
    if (this.search) await this.filterConversations(this.search);
    this.changeDetector.markForCheck();
  }

  selectModel(provider: string) {
    this.active = provider;
    localStorage.setItem('clarifyai.model', provider);
  }

  modelLabel(provider: string) {
    return this.config?.models.find(model => model.id === provider)?.label ?? provider;
  }

  trackTurn(_index: number, turn: Turn) { return turn.id; }

  hasAnswers(turn: Turn) { return Object.keys(turn.answers).length > 0; }

  answerModel(turn: Turn) {
    return turn.calls.at(-1)?.model ? this.modelLabel(turn.provider) : 'Local response';
  }

  group(name: string) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    const week = new Date(today);
    week.setDate(today.getDate() - 7);
    return this.visibleSummaries.filter(chat => {
      const date = new Date(chat.updated_at);
      return name === (date >= today ? 'Today' : date >= yesterday ? 'Yesterday' : date >= week ? 'Previous 7 days' : 'Older');
    });
  }

  private show(chat: Conversation) {
    const previousQuestions = this.latest?.action === 'clarify' ? this.latest.cards.at(-1)?.questions : undefined;
    const keepDraft = this.chat?.id === chat.id && this.latest?.id === chat.turns.at(-1)?.id;
    this.chat = chat;
    localStorage.setItem('clarifyai.chat', chat.id);
    const questions = this.latest?.action === 'clarify' ? this.latest.cards.at(-1)?.questions ?? [] : [];
    this.answers = Object.fromEntries(questions.map(question => [
      question.id,
      (keepDraft && previousQuestions?.some(previous => previous.id === question.id) ? this.answers[question.id] : undefined) ??
        { choices: [], custom: null, other: false, skipped: false },
    ]));
    this.feedback = Object.fromEntries(chat.turns.map(turn => [turn.id, { ...turn.feedback }]));
    this.changeDetector.markForCheck();
  }

  async open(id: string) {
    if (this.busy) return;
    const sequence = ++this.loadSequence;
    this.error = '';
    this.loading = true;
    try {
      const chat = await this.request<Conversation>('conversations/' + id);
      if (sequence !== this.loadSequence) return;
      this.showView('chat');
      this.show(chat);
      this.draft = this.editing = this.metricsId = '';
      this.retry = null;
      if (window.innerWidth <= 720) this.menu = false;
      this.scroll();
    } catch (error) {
      if (sequence === this.loadSequence) this.report(error);
    } finally {
      if (sequence === this.loadSequence) this.loading = false;
      this.changeDetector.markForCheck();
    }
  }

  newChat() {
    if (this.busy) return;
    this.showView('chat');
    this.loadSequence++;
    this.loading = false;
    this.chat = null;
    this.draft = this.error = this.editing = this.metricsId = '';
    this.retry = null;
    if (window.innerWidth <= 720) this.menu = false;
    localStorage.removeItem('clarifyai.chat');
  }

  async rename() {
    if (!this.chat || this.busy) return;
    const id = this.chat.id;
    const title = window.prompt('Rename conversation', this.chat.title)?.trim();
    if (!title) return;
    try {
      const changed = await this.request<Conversation>('conversations/' + id, 'PATCH', { title });
      if (this.chat?.id === id) this.chat = changed;
      await this.refreshList();
    } catch (error) { this.report(error); }
  }

  async remove() {
    if (!this.chat || this.busy || !window.confirm('Delete this conversation and its messages?')) return;
    const id = this.chat.id;
    try {
      await this.request('conversations/' + id, 'DELETE');
      if (this.chat?.id === id) this.newChat();
      await this.refreshList();
    } catch (error) { this.report(error); }
  }

  scroll() {
    setTimeout(() => {
      const element = document.getElementById('conversation');
      if (element) element.scrollTop = element.scrollHeight;
    });
  }

  nearBottom() {
    const element = document.getElementById('conversation');
    return !element || element.scrollHeight - element.scrollTop - element.clientHeight < 160;
  }

  async run(operation: (signal: AbortSignal) => Promise<void>, follow = this.nearBottom()) {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    this.retry = null;
    const controller = new AbortController();
    this.controller = controller;
    try {
      await operation(controller.signal);
      await this.refreshList();
      if (follow) this.scroll();
    } catch (error) {
      if (!controller.signal.aborted) {
        this.report(error);
        this.retry = () => this.run(operation, follow);
      }
    } finally {
      this.controller = null;
      this.partial = '';
      this.busy = false;
      this.changeDetector.markForCheck();
    }
  }

  send() {
    const prompt = this.draft.trim();
    if (!prompt || this.loading || this.pending && !this.editing || !this.active) return;
    const provider = this.active;
    const replaceId = this.editing || undefined;
    return this.run(async signal => {
      if (!this.chat) this.show(await this.request<Conversation>('conversations', 'POST', {}, signal));
      const chat = await this.generate('conversations/' + this.chat!.id + '/turns', { prompt, provider, replaceId }, signal);
      this.show(chat);
      this.draft = this.editing = '';
    }, true);
  }

  edit(turn: Turn) {
    this.draft = turn.prompt;
    this.editing = turn.id;
    document.getElementById('composer')?.focus();
  }

  regenerate(turn: Turn) {
    this.edit(turn);
    return this.send();
  }

  enter(event: Event) {
    const key = event as KeyboardEvent;
    if (key.shiftKey || key.isComposing) return;
    key.preventDefault();
    this.send();
  }

  choose(question: Question, option: string) {
    const answer = this.answers[question.id];
    answer.skipped = false;
    if (question.type === 'single_select') {
      answer.choices = answer.choices.includes(option) ? [] : [option];
      answer.other = false;
      return;
    }
    answer.choices = answer.choices.includes(option) ? answer.choices.filter(choice => choice !== option) : [...answer.choices, option];
  }

  chooseOther(question: Question) {
    const answer = this.answers[question.id];
    answer.other = !answer.other;
    answer.skipped = false;
    if (question.type === 'single_select') answer.choices = [];
  }

  progress(card: Card) {
    return card.questions.filter(question => {
      const draft = this.answers[question.id];
      return draft && !draft.skipped && (draft.choices.length || String(draft.custom ?? '').trim() && (!question.allowCustom || draft.other));
    }).length;
  }

  advance(turn: Turn, skip: boolean) {
    const card = turn.cards.at(-1);
    if (!card) return;
    const answers = Object.fromEntries(card.questions.flatMap(question => {
      const draft = this.answers[question.id];
      return !draft || draft.skipped ? [] : [[question.id, { choices: draft.choices, custom: !question.allowCustom || draft.other ? String(draft.custom ?? '') : '' }]];
    }));
    return this.action(turn, 'advance', { answers, skip });
  }

  action(turn: Turn, action: string, body: unknown = {}) {
    const path = 'conversations/' + this.chat!.id + '/turns/' + turn.id + '/' + action;
    return this.run(async signal => this.show(await this.generate(path, body, signal)));
  }

  async saveFeedback(turn: Turn) {
    try {
      const path = 'conversations/' + this.chat!.id + '/turns/' + turn.id + '/feedback';
      this.show(await this.request<Conversation>(path, 'PATCH', this.feedback[turn.id]));
    } catch (error) { this.report(error); }
  }

  rendered(content: string) {
    let result = this.renderCache.get(content);
    if (!result) {
      const blocks: string[] = [];
      marked.walkTokens(marked.lexer(content), token => {
        if (token.type === 'code' && 'text' in token && typeof token.text === 'string') blocks.push(token.text);
      });
      result = { html: markdownParser.parse(content, { async: false }), blocks };
      if (this.renderCache.size >= 100) this.renderCache.clear();
      this.renderCache.set(content, result);
    }
    return result;
  }

  copy(value: string) {
    navigator.clipboard.writeText(value).catch(error => this.report(error));
  }

  sum(calls: Metric[], key: keyof Metric) {
    if (!calls.every(call => typeof call[key] === 'number')) return 'Unknown';
    const total = calls.reduce((sum, call) => sum + Number(call[key]), 0);
    return key === 'seconds' ? total.toFixed(2) : key === 'cost_usd' ? total.toFixed(6) : String(total);
  }

  exportReport(format: 'json' | 'csv') {
    if (!this.chat) return;
    const rows = this.turns.flatMap(turn => [
      ...turn.calls.map(call => ({ ...call, turn: turn.id, decision: turn.decision, questions: turn.asked.length })),
      ...turn.baseline_calls.map(call => ({ ...call, turn: turn.id, decision: '', questions: 0 })),
      ...turn.evaluation_calls.map(call => ({ ...call, turn: turn.id, decision: '', questions: 0 })),
    ]);
    const keys = ['turn', 'decision', 'questions', 'stage', 'model', 'input_tokens', 'output_tokens', 'total_tokens', 'seconds', 'cost_usd', 'finish_reason'] as const;
    const cell = (value: unknown) => {
      const text = String(value ?? '');
      return '"' + (/^[=+\-@\t\r\n]/.test(text) ? "'" : '') + text.replace(/"/g, '""') + '"';
    };
    const content = format === 'json' ? JSON.stringify(this.chat, null, 2) : [keys.join(','), ...rows.map(row => keys.map(key => cell(row[key])).join(','))].join('\r\n');
    const url = URL.createObjectURL(new Blob([content], { type: format === 'json' ? 'application/json' : 'text/csv' }));
    const download = document.createElement('a');
    download.href = url;
    download.download = 'clariveyra-report.' + format;
    download.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

bootstrapApplication(App, { providers: [provideZonelessChangeDetection()] }).catch(console.error);

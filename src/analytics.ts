import { Component, DestroyRef, inject, Output, EventEmitter, signal } from '@angular/core';
import { CommonModule } from '@angular/common';

type Period = '7d' | '30d' | 'all';
type Activity = { date: string; direct: number; clarified: number };
type Analytics = {
  conversations: number; activeConversations: number; prompts: number; direct: number; clarified: number; pending: number;
  questions: number; averageSeconds: number | null; averageTokens: number | null; calls: number; tokenCoverage: number;
  modelUsage: { id: string; label: string; turns: number }[]; activity: Activity[];
  compared: number; rated: number; averageRating: number | null; preferredEnhanced: number; preferredNormal: number;
  evaluated: number; averageEnhancedScore: number | null; averageNormalScore: number | null;
};

@Component({
  selector: 'app-workspace-analytics',
  imports: [CommonModule],
  templateUrl: './analytics.html',
})
export class AnalyticsPage {
  @Output() startChat = new EventEmitter<void>();
  readonly periods: { value: Period; label: string }[] = [
    { value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }, { value: 'all', label: 'All time' },
  ];
  readonly period = signal<Period>('7d');
  readonly data = signal<Analytics | null>(null);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly peak = signal(1);
  private controller?: AbortController;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.controller?.abort());
    this.load(this.period());
  }

  async load(period: Period) {
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.period.set(period);
    this.data.set(null);
    this.error.set('');
    this.loading.set(true);
    try {
      const response = await fetch('/api/analytics?period=' + period, { signal: controller.signal });
      if (!response.ok) throw Error('Analytics is unavailable. Try again.');
      const result: Analytics = await response.json();
      if (controller.signal.aborted) return;
      this.peak.set(Math.max(1, ...result.activity.map(bucket => bucket.direct + bucket.clarified)));
      this.data.set(result);
    } catch {
      if (!controller.signal.aborted) this.error.set('Analytics is unavailable. Try again.');
    } finally {
      if (!controller.signal.aborted) this.loading.set(false);
    }
  }

  label(date: string, long = false) {
    const monthly = date.length === 7;
    return new Intl.DateTimeFormat(undefined, {
      timeZone: 'UTC', month: 'short', ...(monthly ? long ? { year: 'numeric' } : {} : { day: 'numeric' }),
    }).format(new Date(date + (monthly ? '-01' : '') + 'T00:00:00Z'));
  }

  showTick(index: number, length: number) {
    const interval = length > 18 ? 7 : length > 8 ? 3 : 2;
    return index === 0 || index === length - 1 || (index <= length - 1 - interval && index % interval === 0);
  }

  exportActivity() {
    const data = this.data();
    if (!data) return;
    const csv = ['period,without_clarification,with_clarification,total', ...data.activity.map(bucket =>
      [bucket.date, bucket.direct, bucket.clarified, bucket.direct + bucket.clarified].join(','))].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'clariveyra-activity-' + this.period() + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

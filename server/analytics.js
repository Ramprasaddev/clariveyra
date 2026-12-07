const DAY_MS = 86400000;

function mean(values) {
  const known = values.filter(Number.isFinite);
  return known.length ? known.reduce((total, value) => total + value, 0) / known.length : null;
}

function countQuestions(turn) {
  return turn.asked?.length ?? 0;
}

function buckets(period, today) {
  if (period === 'all') {
    return Array.from({ length: 12 }, (_, index) =>
      new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 11 + index, 1)).toISOString().slice(0, 7));
  }
  const days = Number.parseInt(period, 10);
  return Array.from({ length: days }, (_, index) =>
    new Date(today.getTime() - (days - 1 - index) * DAY_MS).toISOString().slice(0, 10));
}

export function workspaceAnalytics(store, configuredModels, period, now = new Date()) {
  const chats = store.list();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const timeline = buckets(period, today);
  const firstDay = period === 'all' ? null : timeline[0];
  const lastDay = today.toISOString().slice(0, 10);
  const activity = new Map(timeline.map(date => [date, { date, direct: 0, clarified: 0 }]));
  const modelUsage = configuredModels.map(model => ({ label: model.label, id: model.id, turns: 0 }));
  const legacyModels = new Map(configuredModels.map(model => [model.id, 0]));
  let local = 0;
  let active = 0;
  const turns = [];

  for (const chat of chats) {
    const scoped = store.get(chat.id).turns.filter(turn => {
      const date = turn.created_at?.slice(0, 10);
      return !firstDay || (date && date >= firstDay && date <= lastDay);
    });
    if (scoped.length) active++;
    for (const turn of scoped) {
      turns.push(turn);
      const bucket = activity.get(turn.created_at?.slice(0, period === 'all' ? 7 : 10));
      if (bucket) bucket[countQuestions(turn) ? 'clarified' : 'direct']++;
      if (legacyModels.has(turn.provider)) legacyModels.set(turn.provider, legacyModels.get(turn.provider) + 1);
      if (turn.calls?.length) {
        const model = modelUsage.find(item => item.id === turn.provider);
        if (model) model.turns++;
      } else {
        local++;
      }
    }
  }

  const clarified = turns.filter(countQuestions);
  const calls = turns.flatMap(turn => turn.calls ?? []);
  const usage = calls.filter(call => Number.isFinite(call.total_tokens));
  const evaluations = turns.filter(turn => turn.evaluation);
  const comparisons = turns.filter(turn => turn.baseline);
  return {
    period,
    conversations: period === 'all' ? chats.length : active,
    activeConversations: active,
    prompts: turns.length,
    direct: turns.length - clarified.length,
    clarified: clarified.length,
    questions: clarified.reduce((total, turn) => total + countQuestions(turn), 0),
    pending: clarified.filter(turn => turn.action === 'clarify').length,
    averageSeconds: mean(calls.map(call => call.seconds)),
    averageTokens: mean(usage.map(call => call.total_tokens)),
    calls: calls.length,
    tokenCoverage: usage.length,
    models: Object.fromEntries(configuredModels.map(model => [model.label, legacyModels.get(model.id)])),
    modelUsage: [...modelUsage, { label: 'Local response', id: 'local', turns: local }],
    activity: [...activity.values()],
    compared: comparisons.length,
    rated: turns.filter(turn => turn.feedback).length,
    averageRating: mean(turns.map(turn => turn.feedback?.rating)),
    preferredEnhanced: comparisons.filter(turn => turn.feedback?.preference === 'Enhanced').length,
    preferredNormal: comparisons.filter(turn => turn.feedback?.preference === 'Normal').length,
    evaluated: evaluations.length,
    averageEnhancedScore: mean(evaluations.map(turn => turn.evaluation.adaptive_score)),
    averageNormalScore: mean(evaluations.map(turn => turn.evaluation.baseline_score)),
  };
}

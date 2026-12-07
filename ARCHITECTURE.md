# ClariVeyra architecture

Adaptive Intent Clarification Engine for Large Language Models

## Generation

```mermaid
flowchart TD
    A[Angular composer] --> B[Express chat API]
    B --> C[Local greeting rule or selected provider]
    C --> D[Validated decision]
    D -->|Direct or assumptions| E[Complete answer]
    D -->|Material information needed| F[Interactive question card]
    F -->|Continue| G[Reassess using confirmed facts]
    G -->|One critical new question| F
    G -->|Sufficient| E
    F -->|Skip all or round limit| E
    B --> H[(SQLite)]
```

The engine accepts three decisions: `DIRECT`, `CLARIFY`, and `ASSUME_AND_ANSWER`. Question validation accepts up to four unique questions per turn with a maximum of two rounds. Selectable questions require three to five distinct choices. The validator normalizes option strings and objects, removes duplicates, and tries one repair when needed. If repair fails, the selected model answers with assumptions or conditional details. User submissions, individual skips, and cards are stored together with the response.

A provider adapter handles credentials, endpoint shape, JSON mode, streamed completions, timeouts, cancellation, and usage metrics. Both ordinary comparison and clarification use the provider saved on the original turn. The optional Azure evaluation receives both responses, the prompt, and the confirmed context. It returns a validated score and brief explanation.

The server assembles recent user turns and confirmed clarification facts from SQLite. Assistant excerpts remain assistant messages and are treated as conversation context. Structured requests return JSON. The app requests newline-delimited progress for streaming final completions and receives a persisted conversation when generation finishes. An interrupted stream leaves the last saved turn available.

## Storage and API

SQLite stores a conversation row and one ordered row per turn. Versioned, transactional migrations use `PRAGMA user_version`; writes use parameterized statements and foreign keys. The conversation list supports title and prompt search. Turn rows keep model, decisions, clarification cards, answers, baseline, evaluation, feedback, and per-stage metrics.

- `GET /api/config` returns public availability and model labels.
- `GET /api/conversations?q=...` lists or searches conversations.
- `POST /api/conversations` creates a conversation. `GET`, `PATCH`, and `DELETE /api/conversations/:id` manage it.
- `POST /api/conversations/:id/turns` starts or replaces the latest turn.
- `POST /api/conversations/:id/turns/:turnId/{advance,baseline,evaluate,continue}` advances an existing turn.
- `PATCH /api/conversations/:id/turns/:turnId/feedback` persists manual feedback. `GET /api/analytics` retains its all-time metrics by default. Pass `?period=7d` or `?period=30d` for a UTC window. The response also includes activity buckets, model usage, clarification outcomes, and quality aggregates.

API access is restricted to localhost. Provider credentials stay server-side. Request validation, rate limits, sanitized Markdown, serialized writes per conversation, and abortable model requests protect the local workflow. Public multi-user hosting requires its own authentication and authorization design.

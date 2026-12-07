# ClariVeyra

Adaptive Intent Clarification Engine for Large Language Models

Version 1.0.0 · Repository: clariveyra

**Understand first. Generate better.** ClariVeyra is an Angular and Express chat app for getting a complete answer with as few follow-up questions as possible. It answers well-specified requests immediately, uses stated assumptions where reasonable, and asks focused questions when missing information changes the deliverable. Each turn preserves the clarification and the final output together.

## Run locally

Use a supported Node release: 22.22.3 or later in the 22 line, 24.15.0 or later in the 24 line, or 26+. From the directory containing `package.json`:

```powershell
# Run this copy only when setting up a new checkout without a .env file.
Copy-Item .env.example .env
npm ci
npm test
npm run build
npm start
```

Open [ClariVeyra](http://127.0.0.1:3000). Edit `.env` before starting. Existing installations can keep their current `.env` and SQLite database. The rebrand reuses the previous default database filename and saved browser preferences. For an offline demo, set `MOCK_MODE=true`. The model picker labels simulated responses.

| Model | Configuration |
| --- | --- |
| ChatGPT · GPT-4.1 mini | Set `AZURE_API_KEY`, `AZURE_BASE_URL` (the resource's `/openai/v1/` base URL), and `AZURE_MODEL` (deployment name). |
| GPT-OSS-20B | Set `GROQ_API_KEY`. The example supplies the base URL and `openai/gpt-oss-20b`. Existing `API_KEY`, `BASE_URL`, `MODEL`, and `MOCK` values remain supported. |

The selector applies to new prompts. A pending clarification keeps the model that started it. For API reference, see [Azure OpenAI v1 Chat Completions](https://learn.microsoft.com/en-us/azure/foundry/openai/latest) and [Groq GPT-OSS 20B](https://console.groq.com/docs/model/openai/gpt-oss-20b).

SQLite is initialized and migrated at startup. Run `npm run db:init` to initialize it without opening the app. Set `DATABASE_PATH` to choose a persistent directory. For frontend development, keep `npm start` running and open the URL provided by `npm run dev`.

## Compare and rate

Select **Compare** under a response to run the same model on the original prompt and pre-clarification context. The metrics table shows tokens, calls, question count, latency, and estimated cost. Set the input and output prices in USD per million tokens to see estimates. Missing cost and token data appear as unknown. **Evaluate with Azure** adds a rubric-based assessment, and **Rate response** records your own feedback. Set `ENABLE_AUTO_EVALUATION=true` to run the evaluator after an on-demand comparison.

The conversation menu exports JSON with the full conversation and CSV with per-call metrics.

## Workspace views

**Analytics** shows prompt activity, clarification rate and completion, model usage, chat API latency and token usage, and feedback and evaluation summaries. Filter the totals to 7 days, 30 days, or all time. All-time activity charts show the latest 12 calendar months, and the table and CSV export show the same data as the chart. Date buckets use UTC.

**Settings** controls the browser's color theme and the model used for new prompts. It shows configured model availability, evaluation mode, and the current application version. A pending clarification keeps its original model.


## Verification

```powershell
npm test
npm run build
npx playwright install chromium
npm run test:e2e
# Optional live checks using the credentials in your .env
node --env-file=.env tests/live-smoke.js
```

Playwright launches the built application against an isolated mock SQLite database. The live smoke test sends generic test prompts to the configured first-party provider endpoints and can use API quota. See [test results](TEST_RESULTS.txt) and [architecture](ARCHITECTURE.md).

## Local release and deployment

Use `npm ci && npm run build` to build, and `npm start` to run. The production Angular files and API share one loopback-only Express server. Back up production-use databases with SQLite's backup tooling or while the app is stopped. The supplied CI runs a lockfile install, dependency audit, Node tests, Angular build, and Chromium tests.

This release is a single-user workspace. Internet-facing hosting requires authentication, per-user conversation ownership, rate limits and provider spend controls. Model decisions and evaluator scores are advisory. The app uses bounded recent context, and earlier facts can fall outside that window. Structured decisions are buffered for validation. Final answers generated after skipping and continuations can stream.

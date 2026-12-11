# AI analyst

## Status: disabled and not implemented

AI is optional and must not be required for collection, archive, or analytics. `AI_ENABLED` defaults to `false`; no OpenAI client or model request is currently made.

Future requests must run server-side through the official OpenAI SDK and Responses API. Models are configured through environment variables and checked against current supported models. Tool handlers must be typed, read-only, scoped to the one configured club and authorized user, and return server-computed values with filters, evidence IDs, definitions, source, coverage, and caveats.

Numeric answers require tool evidence. The model cannot write official match data, scores, or awards. Validate tool arguments and evidence references; treat player-provided names and notes as untrusted input. AI failures, missing keys, or budget limits must not break core pages. Reports must be labeled as AI-generated and invalidated when their source revision, manual evidence, scoring version, prompt, or model changes.

Do not enable image, voice, or video processing until consent, storage privacy, retention, review, and cost controls are implemented.

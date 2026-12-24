# Web notices Implementation Plan

**Goal:** `GET /api/regions/{id}/web-notices?month=` and `POST .../web-notices/refresh`, per section 3 of
`docs/superpowers/specs/2026-12-23-redesign-backend-contract.md`, with full quotes (the 8-area trial passed on
2026-12-24; owner approved qwen3:14b as the default, the model a setting).

**Spec:** the contract, section 3. Trial script and marks: PROGRESS.md, "Redesign piece 3".

## Design
- `src/backcountry/search.py`: `SearchClient` protocol, `Tavily` (urllib + certifi, key only in the Authorization
  header, no redirects followed, size cap, basic depth = 1 credit), `FakeSearch` for tests.
- `src/backcountry/web_notices.py`:
  - pure: `queries(name, state, month)` (only those three plus fixed topic words), `classify(url, from_news)` with
    `OFFICIAL_SITES` (state park agencies) and `NEWS_SITES` kept in the module, `pages(results)` (https only, an
    official `http://` link moves to `https://` on the same address, duplicates dropped, text capped at 6,000),
    `chunks(pages)` (calls that fit the chat model's 8,192-token window, so Ollama never reloads it), `check(item,
    pages)` (word for word on that page, whole sentence, at most 300 characters, a list item must say it on its own,
    no "the following", nothing addressed to a model), `answer(...)` (at most 8, official first, then newest).
  - `WebNotices` service: cache `data/web_notices/<area>/<month>.json` (24 hours), one check at a time on a background
    thread (inline in tests), waits while the chat is answering, monthly credit count on disk (stops at 900), last
    good answer kept after a failure, refresh once an hour per area (429).
- `api/web_notices_routes.py`: the two routes. The model: `BACKCOUNTRY_NOTICES_LLM`, else the chat's.
- Settings: `search_key` (`BACKCOUNTRY_SEARCH_API_KEY`), `web_notices_dir`, `notices_llm`; `.env.example`;
  `data/web_notices/*` gitignored.

## Tests (tests/test_web_notices.py)
Contract shapes for off / pending / ready / failed; a made-up quote is dropped; a page saying "ignore your
instructions" changes nothing (the system prompt is fixed, the page is data, a quote addressed to a model is dropped);
the search text has only the area, its state and the month; the monthly limit holds at 900; no key: status off, and
areas and planning work as before; the key is only in a header; failure keeps the last good answer; refresh 429
within the hour; month validation; https only; blogs dropped; at most 8, official first.

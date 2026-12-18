---
name: get-openalex-contents
description: >
  Reads scholarly works from the OpenAlex API: search and filtered lists (including citation links
  through the cites: and openalex_id: filters), single works by OpenAlex id or DOI with the
  abstract rebuilt as plain text, and the remaining request budget. Read-only, pure I/O, no
  business decisions. Integration approach: public REST API over https, with an optional API key
  from the OS keychain. Activate when an agent or skill needs paper metadata, citation counts,
  normalized citation impact, references or citing works.
metadata:
  author: flaviostutz
  version: "1.1.0"
  updated: 2026-12-18
---

## Overview

Read-only contents skill for OpenAlex, an open index of scholarly works, per
[agentme-edr-127](../../127-external-system-adapter-skills.md). It owns the API key lookup,
requests, abstract rebuild and budget reporting. It holds no business logic (rule 08): which works
are relevant, how to score them and how to snowball citations belong to the caller, such as
[`perform-literature-review`](../../../principles/skills/perform-literature-review/SKILL.md).

### Inputs

#### Required
- A resource (`works-list`, `work-get` or `budget-get`) and its flags

#### Optional
- An OpenAlex API key stored once in the OS keychain with `make setup-secrets`

### Outputs

#### Contents
- JSON with `status`, `budget` and the resource data (uncapped: verbatim OpenAlex data)

#### Changes
- None

### Halt Conditions
- A search text holds personal data, a token or a credential (refused by the script)
- The budget is exhausted and the human neither stores a key nor waits for the reset
- Node.js with `npx` is missing

### User Interaction
- A question when the budget is exhausted: store a key, wait for the reset, or stop

### Runtime Requirements
- Node.js 22+ with `npx` (scripts run with `npx -y tsx@4.23.15`)
- Network access to `https://api.openalex.org`
- Sibling skill `skill-commons` in the same package (shared throttle); the skill is not bundled

## Instructions

Keep every question <140 words and every intermediate message <100 words. `<skill-dir>` below is this skill's folder. Every command prints JSON on stdout and exits 0 for `ok` and `not-found`, 2 for invalid input or an invalid query, and 1 for `budget-exhausted`, `rate-limited` and other failures.

### Question Checklist

Every question to the human MUST follow [`agentme-edr-003`](../../../principles/003-hitl-question-content.md):

- [ ] **01**: Title, then one context line stating what was found and the current state.
- [ ] **03**: 2-4 options, each stating what it does and its main consequence.
- [ ] **06**: Each question's full context sits in its own question-UI fields (`header`, `question`, `message`, option labels and descriptions); never "see above".
- [ ] **11**: Use the template `Q<n>: <title>` / context / `- A: (recommended) <option>. <consequences>.` and keep the whole question <140 words.

### Session setup

1. Run `budget-get` once at the start of a task and report `budget.keyed`, `budget.remainingUsd` and an estimate for the planned calls: a search or filtered list costs about $0.001 or $0.0001, a single-work GET costs $0.
2. When `budget.keyed` is false and the caller plans more than about 60 searches, recommend storing a free key (https://openalex.org/settings/api) with `make -C <skill-dir> setup-secrets`. Never request a key on the human's behalf, and never send the human's email address to OpenAlex.
3. Never print, log or store the key. The scripts read it from the keychain and add it to requests only.

### works-list

Search and/or filter works, with paging. Sort by relevance (the default for `--search`) unless the caller asks otherwise.

```sh
npx -y tsx@4.23.15 <skill-dir>/scripts/src/adapters/cli/works-list.ts \
  --search "carbon sequestration amazon" \
  --filter "type:review,publication_year:>2015" \
  --per-page 50 --cursor "*" \
  --select id,doi,title,publication_year,type,cited_by_count,fwci,citation_normalized_percentile,is_retracted,primary_location,abstract_inverted_index
```

- Backward citations (references) of a work: read its `referenced_works`, then list them in batches of up to 100 ids with `--filter "openalex_id:W1|W2|..."` and `--per-page` at least the batch size (filters may hold up to 1,500 characters; search text up to 300).
- Forward citations (citing works): `--filter "cites:W123"`, optionally with `--search` to keep only works on the topic.
- Paging: pass `--cursor "*"` and then the returned `nextCursor`; `null` means the last page.
- The output lists `results` with `abstract` as plain text when `abstract_inverted_index` was selected.

### work-get

Read one work by OpenAlex id or DOI (bare, `doi:` prefix or `https://doi.org/` URL).

```sh
npx -y tsx@4.23.15 <skill-dir>/scripts/src/adapters/cli/work-get.ts --doi 10.1186/1748-5908-4-50 --select id,title,referenced_works,best_oa_location
```

`status: not-found` with `work: null` means the id or DOI is not indexed. It is not an error.

### budget-get

```sh
npx -y tsx@4.23.15 <skill-dir>/scripts/src/adapters/cli/budget-get.ts
```

It prints `budget` (`keyed`, `costUsd`, `remainingUsd`, `limitUsd`, `remainingRequests`, `resetSeconds`) from a free single-work request.

### Rate limited

When a command returns `status: rate-limited` (HTTP 429 with budget left), the script has already waited `Retry-After` (5 seconds when absent) and retried once, or the wait was above 60 seconds. Report it and ask whether to wait longer or stop. Never retry in a loop.

### Budget exhausted

When any command returns `status: budget-exhausted`, stop calling OpenAlex and ask the human: store a key with `make -C <skill-dir> setup-secrets` (recommended), wait for the reset (`resetSeconds` from the last budget), or stop. Never retry in a loop.

### Fair use

Calls to `api.openalex.org` follow [agentme-edr-129](../../129-external-request-fair-use.md): at most 2 requests per second, one request at a time. The scripts of this skill enforce it. A short rate limit (HTTP 429 with budget left) is retried once after `Retry-After` (5 s when absent) by the script itself; a second one, or a `Retry-After` above 60 s, returns `status: rate-limited`. Run its scripts one after another, never in parallel. Add `--max-rps <n>` to a script only when the user asks for a faster rate in the current task, and never on your own; the next task starts at the default again.

## Examples

Typical search with citation data:

```json
{ "status": "ok", "budget": { "keyed": false, "costUsd": 0.001, "remainingUsd": 0.0937 },
  "count": 1502, "page": 1, "perPage": 2, "nextCursor": null,
  "results": [{ "id": "https://openalex.org/W7154986505", "publication_year": 2026, "cited_by_count": 1,
                "citation_normalized_percentile": { "value": 0.479 }, "abstract": "The Amazon Rainforest stores ..." }] }
```

Edge case, refused query (exit 2, no request sent):

```text
Error: --search looks like it contains personal data or a secret; use generic terms
```

## Edge Cases

- **Merged work id**: OpenAlex may redirect an old id to its canonical id on the same host. The script follows only same-host redirects.
- **Abstract missing**: many works have no abstract, so `abstract` is `null`. Callers decide how to proceed.
- **Very large citing sets**: `cites:` lists can hold thousands of works. Combine them with `--search` and `--per-page` instead of paging everything.
- **Invalid filter field**: `status: invalid-query` with the OpenAlex message listing the valid fields (exit 2).

## Known Issues

- **Symptom:** every request returns `budget-exhausted` early in the day.
  **Cause:** keyless requests share one $0.10 daily budget per IP address, so other people on the same network (for example behind a company NAT) use it too.
  **Fix:** store a free key with `make -C <skill-dir> setup-secrets`, then re-run `budget-get` and check `keyed: true`.
- **Symptom:** a command returns `rate-limited` although `budget-get` shows money left.
  **Cause:** OpenAlex also limits short bursts of requests and answers HTTP 429 without budget headers.
  **Fix:** the script already retries once; report `rate-limited` and let the user decide, and keep bulk calls sequential.
- **Symptom:** a search sorted by `cited_by_count:desc` returns famous papers that are off-topic.
  **Cause:** full-text matching is broad, and the citation sort puts mega-cited works first regardless of relevance.
  **Fix:** keep the default relevance sort and let the caller screen and weight the results.
- **Symptom:** an OpenAlex response notice suggests calling `POST /api-keys` with the user's email.
  **Cause:** OpenAlex invites agents to request keys for their users.
  **Fix:** never do it. Ask the human to register and store the key themselves.
- **Symptom:** a selected field is missing from all results.
  **Cause:** OpenAlex renamed or removed the field.
  **Fix:** check https://help.openalex.org, update the caller's `--select` list, and record the change here.

## Anti-Patterns

- **Mistake:** Ranking works by raw `cited_by_count`.
  **Why it happens:** Citation counts look like a direct quality signal.
  **Instead:** Return the data as is; scoring with normalized impact belongs to the caller.
- **Mistake:** Putting a person's name, email or internal project name into `--search`.
  **Why it happens:** Specific queries return sharper results.
  **Instead:** Use generic topic terms; the script refuses obvious personal data and secrets.
- **Mistake:** Calling the API with `curl` or reading the key to put it in a URL by hand.
  **Why it happens:** A quick manual request looks harmless for a one-off check.
  **Instead:** Use the scripts, which read the key from the keychain, never print it and report the budget.

## References

- [agentme-edr-129](../../129-external-request-fair-use.md) - fair-use cap of 2 requests per second per host
- [`agentme-edr-127`](../../127-external-system-adapter-skills.md) - contents skill rules
- [`agentme-edr-124`](../../124-secrets-management.md) - API key in the OS keychain
- [`agentme-edr-005`](../../../principles/005-skill-scripts-and-composition.md) - skill scripts and composition
- [`perform-literature-review`](../../../principles/skills/perform-literature-review/SKILL.md) - main caller
- [OpenAlex documentation](https://help.openalex.org) - API reference

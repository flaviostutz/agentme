# Analysis schema

The shape of one action written to `upsert-action`. The file is one action, an array of actions or `{ "executive_summary": "...", "actions": [...] }`. The actions vocabulary is that of [agentme-edr-021](../../../021-findings-and-actions-standard.md); `upsert-action` validates it through the library and rejects the whole batch on any error.

## Attributes

| Attribute | Required | Rule |
| --- | --- | --- |
| `key` | yes | Letters, digits, `.`, `_`, `-`; unique in the plan; the prefix `placeholder-` is reserved |
| `title` | yes | One line naming the change |
| `description` | yes | Numbered steps, <200 words; each step carries the exact command, setting or value its source states, so that nobody has to search for it |
| `executive_summary` | yes | <49 words |
| `details` | no | The short text of the Details column in `chat.md`, <40 words; by default the executive summary |
| `findings` | yes | List of `{ producer, key }`; each a pending finding, in exactly one action. May be empty for an owner action (for instance to find who owns something) that another action depends on |
| `grounding` | yes | `{ level, reasoning }`, level `grounded`, `partial` or `needs_research`; reasoning <100 words |
| `support_group` | no | The group that does the work; one group per action |
| `team_status` | no | `known` (default) or `proposed` for a team invented because the owner is not known; each proposed action needs a `monitor` that depends on it and depends itself on a `research` action that finds the real owner and the first contact, and a team has one status |
| `kind` | no | `fix`, `monitor` (the check that the team of the findings does on a fix of another team) or `research`; `research` is required when `needs_research` |
| `root_cause` | no | <40 words |
| `grouping_reasoning` | no | Why these findings are one action, <40 words |
| `affected_elements` | no | List of `{ element, where, change, source }`, <300 words in total; `where` is the file path (with the line or key when known); `source` is kept in `actions.json` and counted as a source, `actions.md` shows no Source column |
| `how_to_guides` | no | List of `{ label, url, use }`, <150 words in total |
| `how_to_test` | no | <30 words |
| `context_map` | yes for a `grounded` or `partial` action | The researched context, see [Context map](#context-map); <250 words of text |
| `team_request` | only on a `monitor`; one per team of the fixes it depends on | How to ask that team, see [Team request](#team-request); <50 words each |
| `resources` | no | List of resources the action touches (URLs or notes); kept in `actions.json` and counted as a source, not shown in `actions.md` |
| `effort_days`, `effort_confidence` | no | Days (no cap unless `max_effort_days`); `low`, `medium` or `high` |
| `effort_assumptions` | no | Text with the assumptions behind the estimate |
| `complexity` | yes | `low`, `medium`, `high` or `critical`: how hard the work is, combined with the impact of a mistake and the chance that something goes wrong given the size of the context; it tells whether a more senior person or more reviewers are needed (see [phase-3-analyse.md](phase-3-analyse.md#evaluate-the-complexity)). A listed-only action gets a draft from the script |
| `complexity_confidence` | no | `low`, `medium` or `high`; the tables show `?` after the rating unless it is `high` (a draft is `low`) |
| `complexity_reasoning` | yes | Why the rating, <40 words |
| `depends_on` | no | Keys of other actions; no self-dependency, no cycle |
| `depends_reason` | no | Why the dependency exists, <15 words |
| `can_team_do_it` | no | <40 words |
| `doubts` | no | <30 words |
| `not_available` | no | List of what no source gave, <60 words |
| `sources` | yes for a `grounded` or `partial` action | The links behind each statement, see [Sources](#sources) |

A `grounded` or `partial` action names at least one source in `how_to_guides`, `resources` or an element `source`.

## Sources

List of `{ on, links }`: `on` is the statement and `links` are 1 to 5 workspace paths (relative, no `..`, must exist) or `http(s)` URLs (not verified). `upsert-action` rejects an action whose `on` is unknown or repeated.

| `on` | Statement |
| --- | --- |
| `description.N` | Step N of the description. A `grounded` or `partial` action MUST cite at least one source for every step |
| `how_to_test`, `root_cause`, `grouping_reasoning`, `can_team_do_it`, `depends_reason` | That text |
| `grounding` | The grounding reasoning (needs a reasoning text) |
| `doubts.N`, `not_available.N` | Item N (from 1) of that list |

`build` renders the statement as a link to its source (one source) or as the statement followed by `(link, link)` (several). A URL is shown as written; a workspace path is relative to `actions.md` and to the repository root in `chat.md`. Use sources freely: the more of the statements are linked, the easier it is to check them. The links are not counted in the word caps.

## Context map

Built in phase 2 only from the workspace (XDRS, documents and the source files that the findings or `affected_elements` name), never from the network. Every link is an `http(s)` URL or a path relative to the workspace (no absolute path, no `..`); `upsert-action` rejects a relative path that does not exist. Text words are counted (links and `verified_against` are not); fixed values are not counted.

| Attribute | Rule |
| --- | --- |
| `component` | The application, service or code the findings belong to; "not identified" when none is found (and say so in `not_available`) |
| `architecture` | One or two sentences: where the component sits and what it depends on |
| `references` | List of `{ kind, label, url, applies }` (regulations, platforms, guides, XDRS); `applies` says why it matters here. May be empty. `how_to_guides` stays the guides to follow; do not repeat them |
| `teams` | List of `{ name, role, status, source, provides }`, unique names; `role` is `owner` (does the fix), `contributor` (does part of it), `consulted` or `informed`; `status` `known` (default, `source` required) or `proposed`; `provides` is a list of `{ service, source }` the team documents, or `not_available` |
| `processes` | Required: list of `{ team, step, kind, before, source }` or `not_available`; `kind` is `review`, `intake`, `approval` or `policy`; `before` says what the step gates (for instance the release) |
| `work_split` | Required when 2 or more teams are named: list of `{ team, work, based_on, impact }`; `impact` is `core` (a small change on a shared or critical component that others depend on, or one that the rest of the plan cannot work without) or `supporting` |
| `verified_against` | Required: 1 to 10 workspace paths read to double-check the proposal (phase 4) |
| `sources` | Optional: links (workspace paths or URLs) behind the `architecture` text; rendered as links after it |

A `fix` action lists only the `work_split` entries of its own team; the `monitor` lists the full split. A platform team is asked only for what its `provides` documents; when that is `not_available`, ask for the smallest documented change and add a doubt to the `monitor`. A review, intake or approval step of another team becomes its own action of that team, and the fix depends on it; a step of the team's own policy is a note in the steps. Never invent a service, a step or a contact: write `not_available`.

## Team request

Only on a `monitor`, one entry per team that owns a fix it depends on: `{ team, found, how_to_ask, channel, required_info, sources }`.

- `found: true`: `how_to_ask` (the request in your words: where, what to say, what to attach), `channel` (a team or role channel such as a form, queue or mailing list, never a person), `required_info` and at least one link in `sources` from which the instructions were taken. Together under 50 words.
- `found: false`: no `how_to_ask`, `channel` or `required_info`. The report shows "How to contact the team was not found." and a blocker warning.

## Computed by `build`, never written

`severity`, `urgency`, `target`, `sensitive`, `change`, `changelog`, `unblocks` and `raised_from`. `upsert-action` rejects an action that sets them.

## Example

One complete action with every attribute the analysis may write, each with its type: text, list of texts, list of objects. `doubts` and `not_available` are lists, `how_to_test` and `can_team_do_it` are text. A test validates this example against the real validator.

```json
{
  "key": "harden-gateway-tls",
  "title": "Disable TLS 1.0 and weak ciphers on the gateway",
  "support_group": "Platform",
  "kind": "fix",
  "executive_summary": "One configuration change closes the protocol and cipher findings of the gateway.",
  "details": "Raise the minimum protocol to TLS 1.2 and replace the cipher list. Risk: old clients stop connecting. Done when the TLS scan is clean.",
  "description": "1. Set the minimum protocol to TLS 1.2.\n2. Replace the cipher list with the approved one.",
  "root_cause": "The gateway still uses the template created before the security baseline.",
  "grouping_reasoning": "Both findings come from the same gateway configuration.",
  "findings": [
    { "producer": "code-scanner", "key": "CS-1" },
    { "producer": "audit-tool", "key": "AT-7" }
  ],
  "affected_elements": [
    {
      "element": "gateway configuration",
      "where": "tls section",
      "findings": ["CS-1", "AT-7"],
      "change": "min_version 1.2",
      "source": "https://docs.example.invalid/tls-baseline"
    }
  ],
  "how_to_guides": [
    {
      "label": "TLS baseline",
      "url": "https://docs.example.invalid/tls-baseline",
      "use": "approved ciphers"
    }
  ],
  "how_to_test": "Run the TLS scan against the gateway and expect no protocol or cipher finding.",
  "context_map": {
    "component": "Payments API gateway",
    "architecture": "The gateway terminates TLS in front of the payments service and is configured from a platform template.",
    "references": [
      {
        "kind": "platform",
        "label": "TLS baseline",
        "url": "https://docs.example.invalid/tls-baseline",
        "applies": "Sets the minimum protocol and the cipher list."
      }
    ],
    "teams": [
      {
        "name": "Platform",
        "role": "owner",
        "source": "docs/gateway/README.md",
        "provides": [
          { "service": "Gateway TLS configuration", "source": "docs/gateway/README.md" }
        ]
      },
      { "name": "Security", "role": "consulted", "source": "docs/security/reviews.md", "provides": "not_available" }
    ],
    "processes": [
      {
        "team": "Platform",
        "step": "Change requests go through the weekly change review.",
        "kind": "policy",
        "before": "release",
        "source": "docs/gateway/README.md"
      }
    ],
    "work_split": [
      {
        "team": "Platform",
        "work": "Change the TLS section of the gateway template.",
        "based_on": "docs/gateway/README.md",
        "impact": "core"
      }
    ],
    "verified_against": ["docs/gateway/README.md", "docs/security/reviews.md"],
    "sources": ["docs/gateway/README.md"]
  },
  "sources": [
    { "on": "description.1", "links": ["https://docs.example.invalid/tls-baseline"] },
    { "on": "description.2", "links": ["https://docs.example.invalid/tls-baseline", "docs/gateway/README.md"] },
    { "on": "how_to_test", "links": ["docs/gateway/README.md"] },
    { "on": "doubts.1", "links": ["docs/security/reviews.md"] }
  ],
  "grounding": {
    "level": "grounded",
    "reasoning": "The baseline guide lists the protocol and the ciphers."
  },
  "resources": ["https://docs.example.invalid/gateway-runbook"],
  "can_team_do_it": "Yes, the Platform team owns the gateway configuration.",
  "doubts": ["Some partner clients may still need TLS 1.1."],
  "not_available": ["List of clients that connect with old protocols."],
  "effort_days": 2,
  "effort_assumptions": "No change freeze in the next two weeks.",
  "effort_confidence": "medium",
  "complexity": "medium",
  "complexity_confidence": "medium",
  "complexity_reasoning": "One team and one file, but partner clients may break if the cipher list is wrong.",
  "depends_on": ["inventory-gateway-clients"],
  "depends_reason": "The client list shows who breaks."
}
```

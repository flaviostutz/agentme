# Analysis schema

The shape of one action written to `upsert-action`. The file is one action, an array of actions or `{ "executive_summary": "...", "actions": [...] }`. The actions vocabulary is that of [agentme-edr-021](../../../021-findings-and-actions-standard.md); `upsert-action` validates it through the library and rejects the whole batch on any error.

## Attributes

| Attribute | Required | Rule |
| --- | --- | --- |
| `key` | yes | Letters, digits, `.`, `_`, `-`; unique in the plan; the prefix `placeholder-` is reserved |
| `title` | yes | One line naming the change |
| `description` | yes | Numbered steps, <200 words |
| `executive_summary` | yes | <49 words |
| `details` | no | The short text of the Details column in `chat.md`, <40 words; by default the executive summary |
| `findings` | yes | List of `{ producer, key }`; each a pending finding, in exactly one action. May be empty for an owner action (for instance to find who owns something) that another action depends on |
| `grounding` | yes | `{ level, reasoning }`, level `grounded`, `partial` or `needs_research`; reasoning <100 words |
| `support_group` | no | The group that does the work; one group per action |
| `kind` | no | `fix`, `monitor` or `research`; `research` is required when `needs_research` |
| `root_cause` | no | <40 words |
| `grouping_reasoning` | no | Why these findings are one action, <40 words |
| `affected_elements` | no | List of `{ element, where, change, source }`, <300 words in total |
| `how_to_guides` | no | List of `{ label, url, use }`, <150 words in total |
| `how_to_test` | no | <30 words |
| `effort_days`, `effort_confidence` | no | Days (no cap unless `max_effort_days`); `low`, `medium` or `high` |
| `depends_on` | no | Keys of other actions; no self-dependency, no cycle |
| `depends_reason` | no | Why the dependency exists, <15 words |
| `can_team_do_it` | no | <40 words |
| `doubts` | no | <30 words |
| `not_available` | no | List of what no source gave, <60 words |

A `grounded` or `partial` action names at least one source in `how_to_guides`, `resources` or an element `source`.

## Computed by `build`, never written

`severity`, `urgency`, `target`, `sensitive`, `change`, `changelog`, `unblocks` and `raised_from`. `upsert-action` rejects an action that sets them.

## Example

```json
{
  "key": "harden-gateway-tls",
  "title": "Disable TLS 1.0 and weak ciphers on the gateway",
  "support_group": "Platform",
  "kind": "fix",
  "executive_summary": "One configuration change closes the protocol and cipher findings of the gateway.",
  "description": "1. Set the minimum protocol to TLS 1.2.\n2. Replace the cipher list with the approved one.",
  "findings": [
    { "producer": "code-scanner", "key": "CS-1" },
    { "producer": "audit-tool", "key": "AT-7" }
  ],
  "how_to_guides": [{ "label": "TLS baseline", "url": "https://docs.example.invalid/tls-baseline", "use": "approved ciphers" }],
  "grounding": { "level": "grounded", "reasoning": "The baseline guide lists the protocol and the ciphers." },
  "effort_days": 2,
  "effort_confidence": "medium"
}
```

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
| `team_status` | no | `known` (default) or `proposed` for a team invented because the owner is not known; each proposed action needs a `monitor` that depends on it, and a team has one status |
| `kind` | no | `fix`, `monitor` (the check that the team of the findings does on a fix of another team) or `research`; `research` is required when `needs_research` |
| `root_cause` | no | <40 words |
| `grouping_reasoning` | no | Why these findings are one action, <40 words |
| `affected_elements` | no | List of `{ element, where, change, source }`, <300 words in total |
| `how_to_guides` | no | List of `{ label, url, use }`, <150 words in total |
| `how_to_test` | no | <30 words |
| `resources` | no | List of resources the action touches (URLs or notes) |
| `effort_days`, `effort_confidence` | no | Days (no cap unless `max_effort_days`); `low`, `medium` or `high` |
| `effort_assumptions` | no | Text with the assumptions behind the estimate |
| `depends_on` | no | Keys of other actions; no self-dependency, no cycle |
| `depends_reason` | no | Why the dependency exists, <15 words |
| `can_team_do_it` | no | <40 words |
| `doubts` | no | <30 words |
| `not_available` | no | List of what no source gave, <60 words |

A `grounded` or `partial` action names at least one source in `how_to_guides`, `resources` or an element `source`.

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
  "depends_on": ["inventory-gateway-clients"],
  "depends_reason": "The client list shows who breaks."
}
```

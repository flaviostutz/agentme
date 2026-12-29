# XDR Standards Index

This index points to all type- and scope-specific XDR indexes. XDRs (Decision Records) cover Architectural (ADR), Business (BDR), and Engineering (EDR) decisions. Each scope has its own canonical index that lists all XDRs for that scope, organized by subject.

## Scope Indexes

XDRS scopes listed last override the ones listed first. `extends:` and `follows:` declarations in individual scope indexes take precedence over this ordering for their respective resolution concerns (see _core-adr-policy-010.36-root-index-ordering-fallback).

Scopes tagged `disabled` MUST be ignored; `extends-only` scopes apply only via extends; `read-only` scopes MUST NOT be edited (see _core-adr-policy-022)

### _core

Decisions about how XDRs work
[View scope _core](_core/index.md) `read-only`

---

### agentme-core

Meta-governance for the agentme scope (writing standards, content conventions, authoring guidance). Not distributed to consumers.

[View scope agentme-core](agentme-core/index.md)

---

### agentme

Opiniated set of decisions and skills for common development tasks

[View scope agentme](agentme/index.md)

---

### agentme-ref-stateful-rules-engine

Reference decisions and skills to build stateful business rules engines (facts, rules, external tasks, sessions)

[View scope agentme-ref-stateful-rules-engine](agentme-ref-stateful-rules-engine/index.md)

---

### _local (reserved)

_local scope is the default scope for new xdrs and might override other scope decisions. These decisions are local and are not supposed to be shared in other contexts.

Read _local scope index at `_local/index.md` when it exists.

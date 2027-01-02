---
name: agentme-ref-rulesaga-edr-policy-302-releases
description: Releasing a stateful rules engine on Temporal Worker Versioning - sessions pinned to the Build ID computed by build, adapter hotfixes under the same Build ID, rollout with current and ramping versions, retiring drained versions, finished sessions and data conversion. Use when deploying, hotfixing, rolling out or rolling back an application, or changing rules while sessions are open.
apply-to: Deploying stateful rules engines running on Temporal
valid-from: 2026-12-30
---

# agentme-ref-rulesaga-edr-policy-302: Releases

## Context and Problem Statement

Sessions last weeks, and releases happen meanwhile. New rules that recompute an old state can cancel or refund work, and new workflow code can fail to replay a recorded history. The library migrates nothing.

How is a new release deployed, fixed and retired while sessions are open?

## Decision Outcome

**Every session is pinned to the Build ID it started on, computed by `build` from everything that can change how it is processed. Only adapter code may be replaced under the same Build ID.**

A release is one image with workflow, rules, facts, tasks and connectors. Old sessions keep running on the image that started them.

The Build ID is computed and not named by the pipeline, since a changed rule under a reused name would silently recompute old sessions. One workflow version with patches is not used, since every rule change would need a patch and a migration of facts.

### Details

#### 01-build-id-must-be-the-computed-build

The session worker's Temporal Build ID MUST be the `build` of `manifest.json`, and nobody MUST set it by hand. `build` MUST cover every file of the application folder except `adapters/` folders, `manifest.json`, hidden files and Python caches, plus the catalog declarations, which include the data models, the name of the rules engine, and the library code that decides replay and state
handling. Data files of the application are therefore part of it; values the application fetches at run time are not. `lint` MUST fail when `manifest.json` differs, and a worker MUST refuse to start then. The image MUST ship every file of the application folder. Upgrading a third-party package changes no Build ID, so such an upgrade reaches open sessions and MUST be treated as a hotfix of rule `04`.

#### 02-every-worker-must-be-versioned

Workers MUST use Temporal Worker Versioning with sessions pinned. The control worker has its own deployment, `<deployment>-control`, and its own Build ID from the control code, and moves automatically to the current version, so a change of control workflow code MUST use Temporal patching. A deployment name MUST NOT contain a dot. Running unversioned is allowed only where the `STAGE` variable starts with `sbx`, `dev` or `tst`, per [agentme-edr-307](../../../agentme/edrs/platform/307-environment-short-names.md) stage names. The Temporal server MUST be 1.29.1 or newer. The time-skipping test server has no versioning, so versioned behaviour MUST be tested on the development server.

#### 03-a-new-version-must-be-deployed-beside-the-old-one

A change to anything of rule `01` MUST be deployed as new workers next to the running ones, promoted by the project's own pipeline: deploy, then ramp or set the version as current, for both deployments. Without a current version a versioned deployment receives no work, and stops and releases are then not applied. New sessions follow Temporal's current and ramping versions. Choosing the version of a session by feature flag or customer segment is not supported yet. Rollout stages SHOULD follow [agentme-edr-503](../../../agentme/edrs/governance/503-test-groups-and-release-flow.md) rule `05`. Workers SHOULD set the client identity to the image tag, so that history shows which image did each step.

#### 04-a-hotfix-may-change-adapter-code-only

Code in `adapters/` folders MAY be fixed under the same Build ID by replacing the workers of that version. Workflow, facts, rules, task definitions, helpers and the catalog MUST NOT change. Before deploying, the pipeline MUST run `temposaga build-id` inside the new image and fail unless its `build` and `control` equal those of the workers being replaced. An emergency hotfix with reduced tests MUST have the risk record of [agentme-edr-503](../../../agentme/edrs/governance/503-test-groups-and-release-flow.md) rule `06`.

#### 05-rule-and-workflow-defects-must-not-be-hotfixed

A defect outside adapter code MUST be released as a new version. Sessions already on the bad version stay there: they are handled with stops and manual operator actions per [agentme-ref-rulesaga-edr-policy-402](../operations/402-operator.md). Temporal patching MAY be used only for a defect in workflow code that open sessions cannot survive. Rolling back means setting the previous version as current again, which affects new sessions only.

#### 06-a-version-must-be-retired-only-once-drained

The workers of a version MUST keep running until Temporal reports the version drained: its open sessions need them for events, queries and operator actions. A finished session MUST NOT need them: it is read from its saved result and never opened again, per [agentme-ref-rulesaga-adr-policy-102](../../adrs/application/102-evaluation.md) rule `06`.

#### 07-data-must-be-converted-at-the-edge

Reply contracts of external parties SHOULD never change. When the data of a request differs between versions, the application's own conversion layer in front of the engine MUST ask which build the session is on (`Sessions.build_id_of`) and convert to the format of that build. It returns no build for a new session and for one no worker has taken yet; data that starts sessions MUST therefore suit every version that new sessions can go to, such as both sides of a ramp. Services of one version MUST NOT refuse data of a session of another one: its own workers check it and report bad data as an `issue`. A view of such a session SHOULD show what it can and say why the rest is missing.

#### 08-queue-workers-must-share-the-build

Workers of every task queue MUST be released together: same image, `TempoConfig.app` and Build ID, ramped and drained together. Rerouting follows [agentme-ref-rulesaga-edr-policy-303](303-queues.md) rule `06`. A call that no worker of its build takes is not sent. Literal `operations`, `task_queue`, `resend_after`, `resend_backoff`, `poll_backoff` and `poll_max` of a `TaskType` are not part of the Build ID: changing them MAY be released by replacing the workers of a version, checked as in rule `04`.

## References

- [Temporal Worker Versioning](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning)
- [Releases in the library documentation](../../../../rulesaga/README.md#releases)

"""The applications of regosaga/tests_stress_huge as session applications: with connectors and event scenarios.

usage: python generate_sessions.py <out folder> [name ...]
"""

import json

from generate import App, camel, main, write


class SessionApp(App):
    catalog_module = "temposaga.app.facts.catalog"
    task_class, task_options = "TaskType", 'mode="async", late_window=0, '

    def goal_keeps(self) -> str:
        keeps = ", ".join(f'"task.{a}.{t}"' for a in self.aggregates for t in self.tasks_of(a))
        return f"keeps=({keeps},), "

    def ancestors(self, a: str) -> list[str]:
        found: list[str] = []
        for u in self.upstream[a]:
            found += [x for x in [*self.ancestors(u), u] if x not in found]
        return found

    def scenario(self, a: str) -> dict:
        """Own inputs and those upstream, approvals upstream, then a refusal by this aggregate."""
        chain = [*self.ancestors(a), a]
        names = {f"input.{x}." for x in chain}
        events = [e for e in self.inputs() if e["name"].startswith(("input.case", *names))]
        for x in chain:
            for t in self.tasks_of(x):
                subjects = [f"i{n}" for n in range(self.items)] if t != "review" else ["i0"]
                for s in subjects:
                    decision = "rejected" if (x == a and t == "review") else "approved"
                    events.append(
                        {"kind": "outcome", "task": f"task.{x}.{t}", "item": s, "op": "reply", "status": "completed",
                         "output": {"decision": decision}}
                    )  # fmt: skip
        return {"description": f"The {a} refuses a subject.", "events": events, "expect": {}}

    def approvals(self) -> list[dict]:
        """Every desk approves the first subject, upstream areas first; then closure is asked."""
        events = [
            {"kind": "outcome", "task": f"task.{a}.{t}", "item": s, "op": "reply", "status": "completed",
             "output": {"decision": "approved"}}
            for a in self.aggregates
            for t in self.tasks_of(a)
            for s in ([f"i{n}" for n in range(self.items)] if t != "review" else ["i0"])
        ]  # fmt: skip
        return [*events, {"kind": "input", "name": "input.case.closure", "value": {"reason": "done"}}]

    def build(self) -> dict:
        info = super().build()
        root, imports, connectors = self.root, [], []
        for a in self.aggregates:
            write(root / a / "adapters" / "__init__.py", "")
            write(root / a / "adapters" / "connectors" / "__init__.py", "")
            write(
                root / a / "adapters" / "connectors" / "desk.py",
                f'''"""The {a} desk."""\n\nfrom temposaga.app.saga.contract import ExecutionResult, Status\n\n\n'''
                "class Desk:\n"
                + "".join(
                    f"    async def {op}(self, ctx):\n        return ExecutionResult(Status.PENDING, external_id=ctx.key)\n\n"
                    for op in ("submit", "poll", "cancel", "compensate")
                ),
            )
            imports.append(f"from {self.package}.{a}.adapters.connectors.desk import Desk as {camel(a)}Desk")
            connectors += [f'    "task.{a}.{t}": {camel(a)}Desk(),' for t in self.tasks_of(a)]
            write(self.tests / a / "refused.json", json.dumps(self.scenario(a)))
        approved = {"description": "All approve.", "events": [*self.inputs(), *self.approvals()], "expect": {}}
        write(self.tests / "case" / "approved.json", json.dumps(approved))
        late = [*self.inputs()[:1], {"at": 3_000_000}]
        write(self.tests / "case" / "expired.json", json.dumps({"description": "Late.", "events": late, "expect": {}}))
        opened = {"description": "Opening.", "events": self.inputs()[:1], "expect": {}}
        write(self.tests / "case" / "opened.json", json.dumps(opened))
        write(root / "connectors.py", "\n".join(imports) + "\n\nCONNECTORS = {\n" + "\n".join(connectors) + "\n}\n")
        write(root.parent / "approvals.json", json.dumps(self.approvals()))
        return info


if __name__ == "__main__":
    main(SessionApp)

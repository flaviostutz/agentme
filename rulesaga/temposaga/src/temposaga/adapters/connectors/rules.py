"""The rules of a Temporal application: a regosaga engine whose build covers what sessions depend on."""

from regosaga import RegoEngine as RulesAdapter
from temposaga.compat import library_digest, session_app_digest


class RegoEngine(RulesAdapter):
    """A built ruleset for session workers: `temposaga build` writes the manifest it accepts."""

    command = "temposaga"

    def app_digest(self, depends_on: dict[str, list[str]]) -> str:
        return session_app_digest(self.rules_dir, depends_on)

    def library_digest(self) -> str:
        return library_digest()

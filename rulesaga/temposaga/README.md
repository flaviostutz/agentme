# temposaga

Stateful business rules for cases that last weeks: one Temporal workflow per case, rules evaluated by
[regosaga](https://pypi.org/project/regosaga/), and a saga that cancels or undoes external work the rules no
longer need. **Version 0.x: not proven in production.**

```bash
pip install temposaga
temposaga --help
```

Documentation and examples: <https://github.com/flaviostutz/agentme/tree/main/rulesaga>

# Testing tools

Choose the tool for the test task.

| Goal | Guide |
| --- | --- |
| Select tests affected by a change | [Test impact guide](test-impact/README.md) |
| Check test architecture or run impact commands | [Janitor](janitor/README.md) |
| Run browser, accessibility, memory, or infrastructure tests | [Playwright suite map](playwright/README.md#choose-a-suite) |
| Pause, signal, and probe an n8n stack to reproduce timing bugs | [Fault harness](fault-harness/README.md) |
| Run published-image deployment compatibility cells (`tests/deployment/`) | [Deployment cells](playwright/tests/deployment/README.md) |
| Run external-URL release smoke journeys (`tests/smoke/`) | [Smoke suite](playwright/tests/smoke/README.md) |
| Run K3s Helm topology tests (`tests/helm/`) | [Helm testing](../environments/containers/HELM-TESTING.md) |

Nightly deployment cells and release smoke runs report to Currents project `n8n-nightly-compatibility` (`tlfUav`). The [container stack](../environments/README.md) provides managed test services.

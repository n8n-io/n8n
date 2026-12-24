# Quality engineering

Each area owns workspaces and suites. Suites can reuse shared runner configuration and fixtures across workspace boundaries.

| Area | Owns | Start here |
| --- | --- | --- |
| Policy | Repository rules and static checks | [Policy](policy/README.md) |
| Testing | Test selection, architecture checks, and the Playwright runner | [Testing](testing/README.md) |
| Environments | Services and deployment stacks for tests | [Environments](environments/README.md) |
| Efficiency | Resource measurements, microbenchmarks, and load-test tools | [Efficiency](efficiency/README.md) |

Use the [Playwright suite map](testing/playwright/README.md#choose-a-suite) to find existing browser, accessibility, memory, and infrastructure suites.

For deployment and release compatibility suites, start here:

- [Deployment compatibility cells](testing/playwright/tests/deployment/README.md) (`tests/deployment/`)
- [External-URL release smoke suite](testing/playwright/tests/smoke/README.md) (`tests/smoke/`)
- [K3s Helm topology tests](environments/containers/HELM-TESTING.md) (`tests/helm/`)

Nightly deployment cells and release smoke runs report to Currents project `n8n-nightly-compatibility` (`tlfUav`).

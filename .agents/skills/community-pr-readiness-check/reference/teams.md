# Community PR Readiness Check — teams and labels

Owner resolution, the GitHub-team → Linear-team → label mapping, and the Linear ticket label rules used when triaging.

## Contents

- Identifying the owning team
- GitHub team → Linear team → GitHub label
- Linear ticket label rules
  - Always-on label
  - Type label (based on PR title prefix)
  - Team-specific extra label
  - Worked examples

---

## Identifying the owning team

Use the "PR review overview" comment that n8n-devhub[bot] posts on every PR (it starts with `<!-- pr-recommendations -->`). DevHub builds it with the same `OWNERS` parser as CI (`ownership-checks` in `n8n-io/github-actions`), so team aliases and last-match-wins are already applied.

1. Use the overview comment fetched in Step 2 (`n8n-devhub[bot]`, starts with the marker).
2. In its **Ownership** table, take the owner row with the highest **Files owned**. Skip the `Other owners` and `Total` rows. If two owners tie, take the row that comes first.
3. Strip the `@n8n-io/` prefix from the owner to get the GitHub team slug: `nodes`, `iam`, `ai`, etc. A team alias such as `@n8n-io/ai` is stripped the same way (slug `ai`); do not expand it into its teams. Never look up the full `@n8n-io/…` string in the table.
4. If the owner is a user (`@login`, without `@n8n-io/`), or if the table says `No owners matched`, fall back to `catalysts`.
5. Map the GitHub team slug to its Linear team name and PR label using the table below. If the slug has no entry in the table, fall back to `Engineering`.

**Fallback**: if the PR has no overview comment, or if the `Other owners` row has more files than every named owner, read `OWNERS` directly and apply last-match-wins by hand: for each changed file, the last matching rule wins. All the active rules fit on one screen. A `user:@login` owner is a user, not a team.

## GitHub team → Linear team → GitHub label

| GitHub team (`@n8n-io/…`) | Linear team             | GitHub team label  |
|---------------------------|-------------------------|--------------------|
| `catalysts`               | Catalysts               | `team:cats`        |
| `adore`                   | Adore                   | `team:adore`       |
| `ai`                      | AI                      | `team:ai`          |
| `nodes`                   | NODES                   | `team:nodes`       |
| `design`                  | Design                  | `team:design`      |
| `iam`                     | Identity & Access       | `team:identity`    |
| `ligo`                    | Lifecycle & Governance  | `team:lifecycle`   |
| `ai-assistant`            | AI Assistant            | `team:instance-ai` |
| `frontend`                | Adore                   | `team:adore`       |
| `qa-dx`                   | Developer Platform      | `team:qa-dx`       |
| `migrations-review`       | Catalysts               | `team:cats`        |

The **GitHub team label** column is what gets applied to the PR after a successful Linear assignment (see `reference/label-flow.md`).

## Linear ticket label rules

When calling the available Linear MCP issue-update tool to assign a ticket to a team, pass a `labels` array composed of three pieces:

### Always-on label

- `GitHub` — every community PR ticket carries this. In the Linear UI it renders as `source > GitHub`; the `source` prefix is a label-group parent, not part of the API name.

### Type label (from PR title prefix)

| PR title type                                                                          | Linear label   |
|----------------------------------------------------------------------------------------|----------------|
| `feat`                                                                                 | `feature`      |
| `fix`                                                                                  | `bug`          |
| anything else (`perf`, `refactor`, `docs`, `ci`, `chore`, `build`, `test`, `revert`)   | `enhancement`  |

Pass the **child** label name only — Linear silently drops unknown labels, so don't include `type > ` prefixes.

### Team-specific extra label

| Destination team | Extra label    |
|------------------|----------------|
| Catalysts        | `Community PR` |
| NODES            | `community-pr` |
| other teams      | _(no extra)_   |

### Worked examples

- `feat` PR going to Catalysts: `["GitHub", "feature", "Community PR"]`
- `fix` PR going to NODES: `["GitHub", "bug", "community-pr"]`
- `perf` PR going to AI: `["GitHub", "enhancement"]`
- `chore` PR going to Lifecycle & Governance: `["GitHub", "enhancement"]`

## Destination state

| Destination team | Linear state |
|------------------|--------------|
| NODES            | `Review`     |
| any other team   | `Triage`     |

NODES has a dedicated `Review` lane; every other team handles routing inside their own triage.

This same table governs the **issue-ticket** state move when a ready PR is linked onto a referenced issue ticket (SKILL.md step 7B): move the issue ticket to `Review` for NODES, `Triage` otherwise — keyed off the PR's resolved owner team.

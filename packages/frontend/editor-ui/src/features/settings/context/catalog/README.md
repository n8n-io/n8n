# Skills catalog

The editor includes the catalog and a short excerpt from each reviewed SKILL.md.
The detail page asks the instance for SKILL.md or the selected reference.
The instance checks the path against the catalog and caches the file from the
reviewed commit on GitHub's raw file host. These reads do not use the GitHub REST API.
Adding a skill reads the current source and runs the content checks in the
existing GitHub import flow. Catalog changes ship with n8n releases.

## Rollout

Two independent PostHog flags control Skills:

- `143_recommended_skills` shows the three recommendations for `variant` and the
  legacy `recommended_skills_and_discovery` treatment. Neither grants catalog access.
- `173_skills_discover` enables Discover only for `variant`. The tab, detail links,
  picker link, catalog files, and installed-skill metadata also require Skill Sync.
  Users must be able to read and create skills in the same project or globally.

Missing flags and `control` leave the corresponding feature off. Discover views
and adds report `173_skills_discover`. Recommendation events keep the assigned
`143_recommended_skills` treatment.

1. Register `173_skills_discover` in Staging and Production as a user flag with
   `control` and `variant`. Start disabled with a **0%** rollout.
2. Before deployment, save the current `recommended_skills_and_discovery`
   audience as a fixed cohort. Assign that cohort to `variant` on the new flag.
   Keep the rollout at 0% for everyone else. A new flag with the same percentage
   does not select the same users.
3. Verify that the cohort can still open Discover and add skills. Check that
   the two flags receive the correct events. After the editor and backend use
   the new flag, move the cohort to `variant` on `143_recommended_skills`.
   Only then retire the combined treatment. Expand Discover independently.

## Installed skills

The “Added to” label shows each visible scope where the skill was saved. Users can
add the skill to another writable scope. A Global install covers every project.
Discover matches saved source folders, so it recognizes renamed skills. Manual
copies and skills that stopped syncing have no label. The agent picker links to
Discover in a new tab.

## Catalog selection

[`skill-catalog.ts`](../../../../../../../@n8n/api-types/src/skills/skill-catalog.ts) records each source, reviewed commit, category, and requirement.
Community install counts come from the
[Skills.sh all-time leaderboard](https://skills.sh/) snapshot from November 17, 2026.
The ten community entries are a reviewed selection from that leaderboard.
Popularity alone does not establish compatibility.

| Source                                                                                     | Selection                                                                                                                   | License    |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ---------- |
| [n8n-io/skills](https://github.com/n8n-io/skills)                                          | 13 workflow and agent skills                                                                                                | Apache-2.0 |
| [anthropics/skills](https://github.com/anthropics/skills/tree/main/skills/frontend-design) | Frontend design                                                                                                             | Apache-2.0 |
| [juliusbrussee/caveman](https://github.com/juliusbrussee/caveman/tree/main/skills/caveman) | Concise responses                                                                                                           | Apache-2.0 |
| [coreyhaines31/marketingskills](https://github.com/coreyhaines31/marketingskills)          | Copywriting, SEO audit, marketing psychology, content strategy, AI SEO, copy editing, programmatic SEO, and marketing ideas | MIT        |

The n8n routing skill is not an independent capability. The catalog lists
capability skills directly.

n8n skills require the corresponding workflow or agent tools. Content skills
accept material supplied in the conversation. Applying code, browsing sites,
and external actions require suitable tools. Candidates that require a local
CLI, a coding repository, or a subagent runtime are outside this selection.

## Import review

Verify that the skill folder name matches the `name` in `SKILL.md`.
Before adding an entry, review its complete source folder. Check its reference
links, tool requirements, license notices, and parser limits. When you add or change a
reviewed commit, run `git ls-tree -r --name-only "<commit>:<skill-folder>"`
in a checkout of the source repository. Compare the result with the import review.
Record every importable text file in `referenceFiles`, including license files
and files outside `references/`. The tree includes `SKILL.md` automatically.
Do not execute scripts from candidate repositories during this review.

The import review shows any files that exceed the import limits. A
GitHub branch can change after catalog review, so the import checks the current
content. Existing source permissions, duplicate rules, and update checks apply.

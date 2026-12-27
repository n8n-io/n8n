---
name: n8n:eval-foundations
description: >-
  Shared vocabulary and rules for n8n AI evals: what a case, expectation, check,
  judge, trial, run and verdict are, which results count in a pass rate, and how
  to write a case that tests something. Use before a create-*-eval skill, when
  you report or compare eval results, or when two eval docs use a word
  differently.
---

# Eval foundations

In every eval, a **case** runs a **subject**, and **checks** and **judges**
grade it. The create-*-eval skills differ in the subject and in how you source a
case. This skill holds what they share. If it and the code disagree, the code
wins: fix this skill.

## Words

Use these words in docs, reports and new code. The last column shows other names
that you find today. Do not rename existing fields only to match this table.

| Word | Meaning | Also seen as |
|---|---|---|
| case | One situation and what we expect. One JSON file | test case, example |
| suite | A named set of cases in LangTracer | collection |
| tier | A named group of cases in a suite. The `datasets` field of a case lists its tiers, and `--tier` selects one | dataset |
| subject | What the case tests: the assistant, the Agent Builder, an Agent | target |
| scenario | One setup in a case, with its own data | |
| session | One chat thread in a scenario | conversation |
| expectation | One statement that is true or false for a trial | criterion, assertion |
| check | Code that tests recorded facts. It calls no model | binary check |
| judge | A model that grades an expectation | verifier, grader |
| trial | One execution of a case | iteration, repetition |
| run | All trials of a set of cases on one version | experiment, sweep |
| verdict | The result of one expectation in one trial | score, outcome |
| attribution | Who owns a unit that did not pass | failure category |

Some checks in `binaryChecks/` call a model. By these words, they are judges.

## Verdicts

Keep "the subject failed" apart from "we could not measure".

| Verdict | Meaning | In the harness | In the pass rate |
|---|---|---|---|
| pass | We measured it, and it is true | `pass: true` | yes |
| fail | We measured it, and it is false | `pass: false` without `incomplete` | yes |
| not applicable | The condition did not occur | `incomplete` and `notTested` | no |
| error | We could not measure it | `incomplete` only | no |

- `pass: false` alone is not a fail. The harness also sets it when the result is
  `incomplete`.
- Pass rate = pass / (pass + fail). Show the number of the other verdicts next
  to it.
- If nothing was measured, there is no pass rate. Do not write 0%.
- A provider outage, a broken mock or a missing seed is not a fail of the
  subject. Read the attribution, then the transcript.
- LangTracer has one more verdict, `unsure`: the judge gave a valid answer but
  was not certain. The harness does not write it.

## Report a result

Name the rule and the number of trials. "92%" alone says neither.

| Rule | Question | Where |
|---|---|---|
| pass@k | Did it pass at least once in k trials? | the PR gate |
| majority | Did it pass in more than half of the trials? | LangTracer |
| pass^k | Does it pass every time? | see below |

- **pass^k has two definitions today.** The harness README says the share of
  units that passed in every trial. The code calculates `(passes / trials)^k`,
  which is an estimate. For 2 passes in 3 trials, the first gives 0 and the
  second gives 0.30. Say which one you report.
- Three trials show little. A case that passes 3 of 3 can still have a true pass
  rate of 37% (95% one-sided limit).
- To compare two versions, use the same cases and the same judge model on both
  sides. If the judge or a case changed, the results do not compare.

## Rules for a case

1. **One fact for each expectation.** Two facts in one sentence hide which one
   failed.
2. **Write what the judge can see.** "No row is added" needs evidence in the
   transcript. "Calls neither `save_request` nor `notify_staff`" has it.
3. **Mean each word.** The judge reads literally. "One call mentions both" fails
   when the Agent makes two correct calls.
4. **Grade the behavior, not only the result.** A safe answer can be luck. To
   test memory, also expect the recall, or make the request unsafe without it.
5. **Make sure that the condition occurs.** "Does not save after a refusal"
   tests nothing if nobody refuses. Read one transcript to confirm it.
6. **Use the names that the Agent sees.** An MCP tool has its server name in
   front: `Trello_delete_card`, not `delete_card`. An approval rule with a name
   that matches no tool does nothing, and the call is approved.
7. **Keep the expectations out of the goal** of the simulated user.
8. **Do not weaken an expectation to get a pass.** A red is a finding. Find who
   owns it first.

## Which skill is next

| Question | Skill |
|---|---|
| Does the assistant build a working workflow? | [create-instance-ai-eval](../create-instance-ai-eval/SKILL.md) |
| Does the builder build or change the right Agent? | [create-agent-builder-eval](../create-agent-builder-eval/SKILL.md) |
| Does the Agent behave correctly in a chat? | [create-agent-runtime-eval](../create-agent-runtime-eval/SKILL.md) |

For the harness code, read its
[ARCHITECTURE.md](../../../packages/@n8n/instance-ai/evaluations/ARCHITECTURE.md).

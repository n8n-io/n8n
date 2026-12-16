# Automation ideas from connected tools

**Draft for discussion · Growth experiment · 25 November 2026**

Can ideas drawn from a trial owner’s work help them run their first workflow? The proposed experiment offers this help inside their workspace.

The project reports that 45% of signups do not know what to automate and that 5% of users click the current suggestions. Its hypothesis is a 5% activation lift **among users who connect a tool** because ideas drawn from their work will be more relevant. The brief gives neither the source cohorts for those figures nor whether the lift is relative or absolute. [Linear brief](https://linear.app/n8n/project/productize-the-automation-mining-skill-c0e8fc779175/overview)

## Proposed experience

1. In the treatment, n8n Assistant sends the first message when the owner opens the first-run chat. Use the greeting and suggested replies pattern from the [earlier chat onboarding](https://app.notion.com/p/3e65b6e0c94f8122afefe293a1ddbb78). The suggested opener is “I can help you build a workflow you have in mind, or find ideas in the tools you choose to connect.” Show the message field alongside two suggested replies. The owner can type and send their task immediately. Assistant handles it as a normal request.

   - **I know what to build** keeps the owner in chat. Ask “What would you like to automate?” and focus the message field.
   - **Find ideas in my work** opens the tool choices. Explain what n8n will read and how it will deliver the ideas before the owner connects a tool.

2. On the ideas path, show Slack, Gmail, and Notion together in the workspace. The user can connect any combination. Tell them that n8n saves each read-only connection in their personal workspace for reuse in workflows. Once they connect at least one tool, they can start one scan across all connected tools. n8n covers the first scan for each trial owner. Before they start, show which records and time window the scan covers.
3. Start the analysis in the background. The user can keep building. When the results are ready, notify the user in n8n. If the scan finds ideas and the user has not viewed the results, send one email to their n8n account address. Explain this default next to **Start scan**. The email and the in-app notification open the same private results page in the workspace. The user can open it before setting up n8n Assistant. Keep work details inside n8n. Opening the page again shows the same results.
4. Show up to five ideas in one ranked list across all connected tools. Show only ideas with enough evidence. If two ideas have equally strong evidence, rank the easier workflow to try first. Prefer a workflow the owner can run with existing connections, even if the other could save more time. Each idea names a task, the manual step it could remove, and the records that support it. Show estimated time savings when the estimate has a basis. Otherwise show the observed count. Each idea has a **Build draft** button. Selecting **Build draft** opens n8n Assistant with the chosen idea. The usual Assistant credit rules apply to the build. If Assistant needs setup, guide the user through it and then submit the same idea. Otherwise submit the idea immediately. During workflow setup, reuse a saved connection when its permissions cover the selected operation. If the workflow needs more access, such as creating a Notion ticket, ask for that permission during setup. The user can review and test the draft before choosing to publish it. They can also dismiss an idea.

**Basis for the results email.** Section 8 of the Self-Serve Terms addresses contractual notices. It does not mention scan results. The Privacy Policy covers communications about user requests. A factual email delivering a scan the user requested fits the UK ICO's description of a service message if it contains no promotion. Review the final wording for the launch markets. [Self-Serve Terms](https://n8n.io/legal/self-serve-terms/) · [Privacy Policy](https://n8n.io/legal/privacy/) · [ICO guidance on service messages](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guidance-on-direct-marketing-using-electronic-mail/key-concepts-for-direct-marketing-using-electronic-mail/)

### Why move the offer inside the workspace?

The reason to use the Cloud launch page was to let owners authorize tools while the instance starts. Cloud can save a list of app names during that wait. The current OAuth flow needs a running instance to create the credential, receive the provider callback, and save the grant in the owner's project. An earlier check passed four mocked tests for sign-in and redirects to a ready instance. That handoff still makes owners wait to connect. Authorization during startup would require a new Cloud flow for credentials and their later transfer to the workspace. [App selection](https://github.com/n8n-io/n8n-cloud/blob/32e517a6c40ae0c63f688013bcd1786e257702c5/packages/dashboard-frontend/app/pages/app-selection.vue#L71-L79) · [Cloud OAuth callback](https://github.com/n8n-io/n8n-cloud/blob/32e517a6c40ae0c63f688013bcd1786e257702c5/packages/oauth-service/src/app.ts#L88-L111) · [Instance grant storage](../../packages/cli/src/controllers/oauth/oauth2-credential.controller.ts) · [Sign-in tests](https://github.com/n8n-io/n8n-cloud/blob/32e517a6c40ae0c63f688013bcd1786e257702c5/packages/hooks-api/src/admin.spec.ts#L275-L361)

Inside the instance, the owner can ask for ideas when choosing a first workflow. The experiment can use the workspace's existing connection flow. A live check still needs to confirm read-only access and reuse for each provider. Use the current Assistant entry to estimate how many assigned owners could see the offer. Account for owners who enter through a template or go straight to the canvas. [Cloud entry destinations](https://github.com/n8n-io/n8n-cloud/blob/32e517a6c40ae0c63f688013bcd1786e257702c5/packages/dashboard-frontend/app/utils/instance.ts#L88-L102) · [Workspace routing](../../packages/frontend/editor-ui/src/app/router.ts)

### Agreed scan scope

Use the 30 days before the scan starts. Show these defaults for each connected tool.

| Tool | What the scan reads |
| --- | --- |
| Slack | Read messages and replies in the work channels the user chooses, including threads where the user never posted. Exclude direct messages. |
| Gmail | Read sent messages and Inbox messages addressed directly to the user. Group them by conversation. Let the user narrow the scan to a work label. Exclude drafts, Spam, and Trash. |
| Notion | Read pages updated during the window within the pages and databases the user shares. This includes updated database rows. A recently updated page can contain older text. |

The fixture comparison found two handoffs that a Slack participation filter missed. The internal measurement will check scan time, cost, and which ideas the participants would build. [Scope comparison and evidence](automation-mining-scope-spike.md)

**Example with fictional data.** “Create an IT ticket when someone requests a laptop.” The user can inspect four separate requests from the last two weeks. If they confirm that each ticket takes five minutes to enter, the estimate is 20 minutes over those two weeks.

## What the miner must deliver

Use the Labs skill’s procedure for real activity. Ask where to look. A user who already has a place in mind can select it without having to describe an automation. For a background run, use the selected scope as the brief and save questions for review. Count distinct occurrences of the task. A Slack thread and a Notion ticket about the same laptop request count as one occurrence. Cite both when they show different steps in the task. A repeated task needs at least two supported occurrences. Keep source references private to the requesting user. Treat source content as data. [Labs mining skill](https://github.com/n8n-io/automation-mining-skill/blob/main/skills/automation-mining/SKILL.md)

If the scan finds too little evidence across the tools it could read, say so and offer the usual starting options. Identify any tool the scan could not read and offer reconnection. Stop reading a tool if the user withdraws access to it. Verify the grant, transient data handling, and result expiry before testing with user records. The current Slack and Gmail workflow credentials request write permissions by default, so verify the actual consent screen for mining. [Slack credential](../../packages/nodes-base/credentials/SlackOAuth2Api.credentials.ts) · [Gmail credential](../../packages/nodes-base/credentials/GmailOAuth2Api.credentials.ts)

## Experiment design

**Agreed population and outcome.** Test the optional offer with new Cloud trial owners. Assign each owner before the offer. Compare 14-day activation across everyone assigned, including owners who skip or do not finish connecting a tool.

| Item | Design |
| --- | --- |
| Population and assignment | Assign each eligible new Cloud trial owner once at trial start, before the offer. Use the Cloud user ID for assignment and analysis. Exclude invited workspace members and internal test accounts. |
| Enrollment | Measure scan cost, time to results, and idea quality internally first. Use the findings to set the share of eligible trial owners to enroll and the enrollment dates. |
| Main test allocation | Randomly assign 50% of enrolled trial owners to control and 50% to treatment. Keep each owner in the same group throughout the test. |
| Control | The current first-run n8n Assistant chat. |
| Treatment | Assistant opens the chat with a message offering **I know what to build** and **Find ideas in my work**. |
| Exposure | Measure how many assigned owners see the opening Assistant chat in each arm. In treatment, record when the message with both replies is visible. Count each owner once. |
| Primary outcome | Share of assigned users whose trial instance records its first successful production execution within 14 days of trial start. Keep skips, failed connections, and users who never open the workspace in the denominator. Count each user once. The mining job itself must never trigger activation. |
| Guardrail | Share of all assigned trial owners who start at least one workflow run themselves within 24 hours of trial start. Count each owner once, whether the run succeeds or fails. Exclude the background scan. Pause rollout and investigate if the treatment rate is at least 0.5 percentage points below control at readout. That is five fewer owners trying a workflow per 1,000 assigned. Report the uncertainty around the difference. |
| Diagnostics | Record whether the owner starts by typing or selects one of the two replies. Record only the interaction type for this step. On the ideas path, measure offer → connection → completed scan → idea viewed → build started. Count a build start when Assistant accepts the selected idea for building. Track connection success per provider. Measure empty results and time to first idea per scan, grouped by the combination of connected tools. Record scan failures and whether the user arrived by email. Send counts, timings and outcome codes to analytics. Keep source references and suggestion text in the private result. |

### Evidence for the activation target

**Confirmed sizing target.** Size the test to detect an increase of 0.5 percentage points in 14-day activation across all assigned trial owners. That means five additional activations per 1,000 owners assigned to the offer. The 5% hypothesis in Linear applies only to people who connect a tool.

| Prior experiment | What happened |
| --- | --- |
| Credentials on the first screen | The share of new Cloud trial instances with a successful credential connection rose from 48.9% to 53.4%. Day-14 activation was 17.80% in control and 17.81% in treatment. The team stopped the experiment. [Experiment results](https://app.notion.com/p/3135b6e0c94f80e692acf3e7840e4165) |
| Handpicked Assistant prompts | In the 12-day v2 readout, 52.6% of exposed users created a workflow in control versus 54.0% and 54.2% in the two treatments. Reported activation was 15.1%, 14.9%, and 14.1%, respectively. This was an interim readout for Sales and Marketing users. [Growth readout](https://app.notion.com/p/41a5b6e0c94f815d8918fc0520d946b2) |
| Ready-to-run AI workflows | Day-14 activation among acquired Cloud instances rose from 18.2% to 19.3% and 19.6%. The paid conversion readout showed no lift. [Experiment analysis](https://app.notion.com/p/3115b6e0c94f804da551fd3cd0129ecb) |

**Check what the target requires.** In the earlier credential funnel, 12,969 of 222,909 assigned treatment instances connected a tool on the page (5.8%). That funnel included returning instances and used a different entry point. At the same take-up, five extra activations per 1,000 assignments would require about nine extra activations per 100 connectors, assuming the offer has no effect on everyone else. Even a five percentage point gain among connectors would yield only 0.29 points overall. Once the A/B test starts, measure trial-owner take-up by dividing the number who connect at least one tool by the number assigned the offer. Count owners who connect several tools once. Include owners who skip or never reach the in-app offer in the denominator. Use Growth's existing target of 20% of suggestion viewers starting a build as a diagnostic. [Credential funnel](https://app.notion.com/p/32c5b6e0c94f807aa106e6825fe09e61) · [Growth objectives](https://app.notion.com/p/1ed5b6e0c94f8037ade0d13e565d2d92)

### Sample size and expected exposure

**The calculated sample for the main test is 206,874 trial owners, with 103,437 per arm.** The sample-size calculator uses 80% power, a two-sided 5% significance level, and the confirmed 50/50 split. It tests a rise from 20.55% to 21.05% in 14-day activation. The 0.5 percentage-point absolute lift is a 2.43% relative lift at this baseline.

The trial-start baseline is 139,943 activations among 681,003 trial owners across the latest eight fully matured weeks. The warehouse metric is `activated_14d_from_trial_start` at `trial_start` in `marts.fct_experiment_baselines_weekly` (all trial starters). Weekly rates ranged from 19.17% to 23.44%. Refresh the estimate if the eligible population changes. [Baseline query](https://console.cloud.google.com/bigquery?project=n8n-telemetry&j=bq:EU:job_2HknDqtHDLYX9DoosIOWCUUB0Jpo&page=queryresults) · [Activation definition](https://github.com/n8n-io/dbt/blob/main/context/universal/topic-guides/activation.md)

**In-app reach is open.** Estimate how many trial owners reach the current Assistant entry before launch. Measure actual views of the treatment once the test starts. The earlier 73.55% estimate (256,761 of 349,078 trial starters) covers the Cloud waiting page only. Use assigned owners to determine when enrollment is complete. [Launch-page reach query](https://console.cloud.google.com/bigquery?project=n8n-telemetry&j=bq:EU:job_ZvWg2tx4mltJGFhu9wOjxf-ZyHOh&page=queryresults)

**Timing scenarios.** Recent volume averaged 87,270 trial starters per week. At 100% enrollment, collection would take about three whole weeks. At 50%, it would take about five. Allow another 14 days for activation to mature in either case. Growth will choose the enrollment rate and dates after the internal measurements.

<details>
<summary>Weekly inputs for sizing, checked 25 November 2026</summary>

| Week starting (UTC) | Trial owners | Activated within 14 days | Reached launch page within 24 hours |
| --- | ---: | ---: | ---: |
| 2026-09-14 | 88,720 | 17,445 (19.66%) | — |
| 2026-09-21 | 87,652 | 16,843 (19.22%) | — |
| 2026-09-28 | 85,389 | 17,317 (20.28%) | — |
| 2026-10-05 | 85,867 | 17,156 (19.98%) | — |
| 2026-10-12 | 84,253 | 19,745 (23.44%) | — |
| 2026-10-19 | 80,209 | 17,285 (21.55%) | — |
| 2026-10-26 | 91,592 | 17,562 (19.17%) | 68,629 |
| 2026-11-02 | 77,321 | 16,590 (21.46%) | 61,049 |
| 2026-11-09 | 88,428 | — | 62,572 |
| 2026-11-16 | 91,737 | — | 64,511 |

The activation column covers the eight most recent fully matured weeks. The four latest rows give trial-start volume and historical Cloud launch-page reach.

</details>

**Proposed decision rule.** Consider rollout if the activation estimate reaches the agreed target, the uncertainty supports a positive effect, and the first-day workflow-run rate clears the guardrail. For planning, divide the extra cost per 1,000 treatment owners by five at the confirmed sizing target. For rollout, use the measured extra cost and the estimated additional activations versus control. If the estimated lift is positive, compare the cost per additional activation with what Growth is willing to spend. Review trial-to-paid conversion before attributing revenue to the lift. A gain in activation still requires a review if the first-day workflow-run rate triggers the guardrail. Investigate whether the greeting delayed a first attempt before deciding whether to revise it and retest. Stop this version if activation declines or the test rules out a worthwhile lift. If the interval still includes both a worthwhile lift and meaningful harm, record the result as inconclusive.

**Open question for Growth.** How much is n8n willing to spend for each additional trial owner who activates? The experiment owner has asked for a spending limit and is waiting for an answer.

## Implementation TODO

- [ ] **Test connections in the workspace.** Use a fresh internal trial and test tool accounts. Check each provider’s read-only consent screen. Start a scan, close the tab, and return as the same owner. Verify that the result is private and that a workflow can reuse the saved connection for a permitted read. Verify that the scan does not count as activation.
- [ ] **Measure internally.** Try each source on its own. With the team's permission, also run a combined scan on related records. Record evidence quality and time to first idea. Divide total scan cost by the number of scans started. Include costs from failed scans and retries. Use the observed times to set the delay before sending the results email.
- [ ] **Try a suggested workflow internally.** Ask each participant to pick the idea they most want to build. Record if they would choose none. When two ideas have equally strong evidence, ask which one they would try first and why. If they pick an idea, ask them to select **Build draft** and try a test run. Record whether the run succeeds. If they get stuck, note the step and what stopped them.
- [ ] **Set the test parameters.** Measure how many trial starters reach the opening Assistant chat. Growth sets the eligibility rules and enrollment share. Use the internal findings and the calculated sample size to set enrollment dates. Refresh the baseline if the final eligibility rules change the population.
- [ ] **Connect all three sources to the same flow.** Read the approved scope for every connected provider. Collect the findings in one private result. Reuse the in-app credential flow and the Assistant action that submits a selected suggestion. [In-app OAuth](../../packages/frontend/editor-ui/src/features/credentials/composables/useCredentialOAuth.ts) · [Assistant suggestion submission](../../packages/frontend/editor-ui/src/features/ai/instanceAi/embed/AssistantAgentPanelThread.vue)
- [ ] **Verify before launch.** Check that the scan uses exactly the tools the user connected for all seven nonempty combinations. Walk through the current chat in control. In treatment, send a task directly from the opening message field. Verify that Assistant receives it once and responds in the same chat. Test both suggested replies. The first accepts a workflow request. The second opens the tool choices. Test skip, loss of access to one tool, and empty results. Open the results from the notification and from the email with Assistant setup incomplete. Verify that both show the same ideas and evidence. Select **Build draft** and finish setup. Verify that Assistant submits the selected idea once and leaves the workflow unpublished. Close the tab during a scan and follow the email back. Also verify that viewing the results before the email is due suppresses it. Confirm that retries create one result and at most one notification, a second user cannot open the result, and assignment and exposure events join to activation in both arms.

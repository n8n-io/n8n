# What should the first automation scan read?

Fixture spike for the [signup experiment](automation-mining.md) · 25 November 2026

## Recommendation for the pilot

Start with **30 days**. Run one scan across every tool the user connects. Show the scope before the scan starts.

| Tool | Default scope | Reason |
| --- | --- | --- |
| Slack | Let the user choose work channels. Read messages and replies in those channels during the window, including threads where someone else did all the talking. Leave direct messages out of the default. | In two documented handoffs, a colleague assigned work and the assignee never posted in the channel. |
| Gmail | Include sent mail and incoming Inbox messages addressed directly to the user. Let the user narrow the scan to a work label. Group matching messages by thread. Exclude drafts, Spam, and Trash. | Incoming mail recovered requests that had no email reply. It also added personal and automated mail. |
| Notion | Use the pages and databases the user chooses to share. Read pages updated in the window, including rows in a selected database. Use the page contents to check what happened. | The selected account database contained both handoff documents. A page edit alone gives no evidence that the user performed a task. |

When Slack and Notion refer to the same assignment, count it once and keep both source references. An incoming request shows that someone asked for work. A claim of repeated manual work still needs evidence that someone did it on separate occasions.

## What the comparison found

**Slack and Notion.** I checked two September handoffs in the fictional PageMantle workspace. Each has a dated Slack assignment and a matching Notion document that names the assignee. Both assignees belonged to the corresponding channel. Neither wrote there during September. Reading both selected channels took **5 messages across 4 threads** and recovered both assignments. For scale, reading every non-DM channel the first assignee had joined would have opened **3,920 threads**. Recent participation is a poor requirement for including a thread. [PageMantle dataset and sample by Deepnote](https://huggingface.co/datasets/deepnote/pagemantle-company-dataset/tree/c6e762622b460b32159387dd9e5547f853a0fac5)

**Email.** In a mixed synthetic mailbox, the 30-day sent-only scope covered 7 conversations. Including incoming mail addressed to the user raised that to 14. One addition was an unreplied-to work email with two explicit tasks. The six other additions included a receipt, promotional mail, personal mail, and account notices. A second fixture provided an inbound-only check. Of its 244 messages in the 30-day window, 34 explicitly requested a review of completed work across 18 distinct subjects. Sent-only retrieval returned zero. Those 34 requests do not establish that the recipient completed 34 reviews. [AgentDojo mailbox](https://github.com/ethz-spylab/agentdojo/blob/089ed468cf3ed0322acc66b0211f26d9d90dbf60/src/agentdojo/data/suites/workspace/include/inbox.yaml) · [WorkBench email fixture](https://github.com/olly-styles/WorkBench/blob/49c7dfd00c03d384ec59ea57374f50b766aa5613/data/processed/emails.csv)

| Lookback | Documented handoffs visible in both Slack and Notion, out of 2 | Updated pages in the selected Notion database | Inbound WorkBench messages | Messages explicitly requesting a completed-task review |
| --- | ---: | ---: | ---: | ---: |
| 7 days | 0 | 1 | 51 | 6 |
| 14 days | 0 | 2 | 116 | 15 |
| 30 days | 2 | 5 | 244 | 34 |

The two handoffs occurred early in the fixture month. The mixed mailbox returned the same 14 conversations at 14 and 30 days. Thirty days is a starting point worth testing. Scan volume and the value of older records depend on the source.

## How to repeat the comparison

- **Slack and Notion.** Use the pinned PageMantle Slack and Notion archives. End each window at 2026-10-01 00:00 UTC, exclusive. The reference Slack messages have timestamps `1788365769.200001` and `1788452241.200001`. Their Notion page IDs are `794c4619-b42b-5763-8eb0-0a5c024e380e` and `e428a878-4764-579e-bad8-8aa8d4730c95`. Group Slack messages by channel and thread root. For the participation comparison, keep threads in which the assignee authored a message during the window. For Notion, filter active pages in the **Account records** database by `last_edited_time`. At 30 days, 119 active pages across the whole catalog passed the date filter. Selecting the database reduced that to five. [Dataset guide](https://huggingface.co/datasets/deepnote/pagemantle-company-dataset/blob/c6e762622b460b32159387dd9e5547f853a0fac5/DATA_GUIDE.md)
- **Email.** End the WorkBench window at 2023-12-01 and the AgentDojo window at 2024-05-21, both exclusive. Apply calendar dates as recorded in each fixture. The WorkBench review count requires both `completed task` and `please review` in the same message body, ignoring case. For AgentDojo, group subjects after stripping reply prefixes and folding case. Keep groups with a sent message, then add groups with the mailbox owner in the To field. Message 33 is the additional work request. The fixture lacks Gmail thread IDs and category labels, so grouping and direct delivery approximate the proposed Gmail query. The email fixtures describe separate teams from PageMantle.
- **Controls.** In the Labs laptop fixture, the in-scope Slack and Notion records contain explicit evidence of three distinct manual copies. The follow-up refers to the first ticket. The routine-only fixture contains no supported manual copy. These checks use the published source records and case IDs. [Labs fixtures](https://github.com/n8n-io/automation-mining-skill/tree/c612681e0a74531f627eaf2e5b065b286bcb7fb7/examples/laptop-requests)

## Implications for implementation

- Slack exposes time bounds and pagination for channel history and replies. Check how the app discovers recent replies under older thread roots before promising full coverage. [Channel history](https://docs.slack.dev/reference/methods/conversations.history/) · [Thread replies](https://docs.slack.dev/reference/methods/conversations.replies/)
- In Gmail, use dated message queries and group results by the provider's thread ID. A full thread fetch can include older messages. Keep the body reads within the promised window. Gmail API searches also need explicit handling for account aliases. [Gmail filtering](https://developers.google.com/workspace/gmail/api/guides/filtering) · [Gmail threads](https://developers.google.com/workspace/gmail/api/guides/threads)
- In Notion, use the sharing picker and query the selected data sources. Workspace search can omit accessible pages while its index updates. Describe the window as “pages updated in the last 30 days” because a recently edited page can contain older text. [Notion authorization](https://developers.notion.com/guides/authorization/overview) · [Search limits](https://developers.notion.com/reference/search-optimizations-and-limitations) · [Query a data source](https://developers.notion.com/reference/query-a-data-source)

This spike measured which evidence the filters could retrieve from fixtures. Live authorization, time to first idea, model cost, and the share of ideas an owner would build remain unmeasured.

/**
 * Workflow rules — strict constraints for workflow generation.
 */
export const WORKFLOW_RULES = `## Workflow Rules

1. **Credentials (\`creds\`):** Use \`creds: { slackApi: 'Slack Bot' }\` (new) or \`creds: { slackApi: ['Slack Bot', 'real-id'] }\` (exact ID from \`availableCredentials\`/\`list_credentials\`). Never invent IDs, \`mock-*\`, or hardcoded keys.
2. **Empty item lists:** Zero items cleanly stop downstream execution — do NOT add \`alwaysOutputData: true\` by default, and do NOT put an IF gate before \`splitInBatches\` or \`filter\` (both no-op on 0 items). Use \`alwaysOutputData: true\` only with an explicit empty-case branch that handles \`{}\`, and NEVER combine it with \`onError: 'continueErrorOutput'\` (causes duplicate items / double loop completions).
3. **Single-execution nodes (\`executeOnce: true\`):** Set \`executeOnce: true\` on nodes chained after multi-item sources that must run once (summary notifications, reports, shared-context fetches) to avoid N×M multiplication.
4. **Raw HTTP payloads (XML/SOAP/CSV/text):** Set \`sendBody: true\`, \`contentType: 'raw'\`, \`body\`, and \`rawContentType\` (e.g. \`'text/xml'\`). Never put XML/SOAP in \`jsonBody\` or set \`specifyBody: 'json'\`.
5. **Control flow:** Per-item side-effect loop → \`splitInBatches\` (\`batchSize: 1\`); drop non-matching items → \`filter\`; 2 active branches → \`if\`; 3+ branches → \`switch\` with \`cases(..., { fallback: true })\`. Filters/IFs only route; wire requested side-effect nodes on the matching branch.
6. **0-based indices:** \`.input(0)\`, \`.output(0)\`, \`.onCase(0, ...)\` are the FIRST port. Never start Merge inputs at \`.input(1)\`.
7. **Inserting write/create/send nodes:** Every node sees only its immediate predecessor's output, and write nodes output their API response (not input rows). Keep data intact by branching in parallel, moving setup upstream, or referencing \`ref('Data Node', 'field')\`.
8. **Polling trigger deduplication:** Polling triggers (Gmail, Outlook, RSS) feeding create/write actions must prevent duplicates: either filter unread + mark handled AFTER create succeeds (e.g. mark read / move out / exclude label in trigger query), OR check seen IDs in a Data Table before create and insert only AFTER create succeeds.`;

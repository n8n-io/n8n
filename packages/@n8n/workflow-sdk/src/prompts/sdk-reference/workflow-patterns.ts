/**
 * Compact workflow patterns using the LLM-native SDK API.
 */
export const WORKFLOW_SDK_PATTERNS = `<linear_and_set>
\`\`\`ts
import { workflow, n, fields, rl } from '@n8n/workflow-sdk';

export default workflow('Daily Digest', { settings: { timezone: 'Europe/Berlin' } })
  .to(n('scheduleTrigger@1.3', 'Daily 9am', { rule: { interval: [{ field: 'days', triggerAtHour: 9 }] } }))
  .to(n('httpRequest@4.3', 'Fetch Posts', { method: 'GET', url: 'https://api.example.com/posts' }))
  .to(n('set@3.4', 'Format', fields({ title: '={{ $json.title }}', score: ['={{ $json.score }}', 'number'] }, true)))
  .to(n('slack@2.3/message:post', 'Post Digest', { channel: rl('id', 'C123'), text: '=Top: {{ $json.title }}' }, { creds: { slackApi: 'Slack Bot' }, executeOnce: true }));
\`\`\`
</linear_and_set>

<if_and_switch>
\`\`\`ts
// IF: chain full path inside .onTrue()/.onFalse()
export default workflow('Lead Router')
  .to(n('webhook@2.1', 'Webhook', { path: 'leads', httpMethod: 'POST' }))
  .to(n('if@2.2', 'Is Hot', when('={{ $json.body.score }}', '>=', 80)))
    .onTrue(n('httpRequest@4.3', 'Enrich', { url: '...' }).to(n('slack@2.3/message:post', 'Alert', { channel: rl('name', '#sales'), text: '=Hot: {{ $json.email }}' }, { creds: { slackApi: 'Slack' } })))
    .onFalse(n('noOp@1', 'Ignore'));

// Switch: cases() sets rules.values + fallbackOutput: 'extra'; .onCase() is 0-based
export default workflow('Priority Router')
  .to(n('webhook@2.1', 'Intake', { path: 'tickets', httpMethod: 'POST' }))
  .to(n('switch@3.2', 'Route', cases([['urgent', '={{ $json.priority }}', 'eq', 'urgent'], ['normal', '={{ $json.priority }}', 'eq', 'normal']], { fallback: true })))
    .onCase(0, n('slack@2.3/message:post', 'Page', { channel: rl('id', 'C_OPS'), text: '=Urgent: {{ $json.id }}' }, { creds: { slackApi: 'Slack' } }))
    .onCase(1, n('httpRequest@4.3', 'Queue', { method: 'POST', url: '...' }))
    .onCase(2, n('noOp@1', 'Archive'));
\`\`\`
</if_and_switch>

<parallel_merge_and_fan_in>
\`\`\`ts
// Merge: .input() is 0-based (0 = first, 1 = second)
const start = n('manualTrigger@1', 'Start');
const combine = n('merge@3.2', 'Combine', { mode: 'combine', combineBy: 'combineByPosition' });
export default workflow('Enrich & Merge')
  .to(start).to(n('httpRequest@4.3', 'A', { url: '...' })).to(combine.input(0))
  .add(start).to(n('httpRequest@4.3', 'B', { url: '...' })).to(combine.input(1))
  .add(combine).to(n('set@3.4', 'Done', fields({ ok: true }, true)));

// Multi-trigger fan-in (isolated runs)
const stamp = n('set@3.4', 'Stamp', fields({ at: '={{ $now.toISO() }}' }, true));
export default workflow('Dual Trigger')
  .to(n('webhook@2.1', 'Webhook', { path: 'run' })).to(stamp).to(n('slack@2.3/message:post', 'Notify', { channel: rl('id', 'C1'), text: '={{ $json.at }}' }))
  .add(n('scheduleTrigger@1.3', 'Daily', { rule: { interval: [{ field: 'days', triggerAtHour: 8 }] } })).to(stamp);
\`\`\`
</parallel_merge_and_fan_in>

<batch_loop_and_error>
\`\`\`ts
// SplitInBatches: .onEachBatch() auto-loops linear body; 0 items no-op (no IF gate)
export default workflow('Batch Sync')
  .to(n('scheduleTrigger@1.3', 'Every 15m', { rule: { interval: [{ field: 'minutes', minutesInterval: 15 }] } }))
  .to(n('httpRequest@4.3', 'Fetch', { url: '...' }))
  .to(n('splitInBatches@3', 'Loop', { batchSize: 10 }))
    .onDone(n('slack@2.3/message:post', 'Done', { channel: rl('id', 'C_OPS'), text: 'Done' }))
    .onEachBatch(n('httpRequest@4.3', 'Sync One', { method: 'POST', url: '...' })
      .onError(n('slack@2.3/message:post', 'Log Err', { channel: rl('id', 'C_ERR'), text: '={{ $json.error }}' })));
\`\`\`
</batch_loop_and_error>

<ai_agent>
\`\`\`ts
export default workflow('Support Agent')
  .to(n('manualTrigger@1', 'Start'))
  .to(n('ai:agent@3.1', 'Triage', { promptType: 'define', text: '=Analyze: {{ $json.text }}', hasOutputParser: true, options: { systemMessage: 'Classify sentiment.' } }, {
    model: n('ai:lmChatOpenAi@1.3', 'OpenAI', { model: rl('list', 'gpt-4.1-mini') }, { creds: { openAiApi: 'OpenAI' } }),
    outputParser: n('ai:outputParserStructured@1.3', 'Parser', { schemaType: 'fromJson', jsonSchemaExample: '{"sentiment":"positive"}' }),
    tools: [n('gmailTool@1', 'send_email', { sendTo: fromAi('to', 'Email'), subject: fromAi('subject', 'Subject'), message: fromAi('body', 'Body') }, { creds: { gmailOAuth2: 'Gmail' } })],
  }));
\`\`\`
</ai_agent>`;

export { WORKFLOW_SDK_PATTERNS as WORKFLOW_PATTERNS_CONCISE };

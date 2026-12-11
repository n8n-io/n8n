/**
 * Workflow SDK guide for builder agents.
 *
 * One compact reference for the compact call form. Every token here is read on
 * every workflow build, so each line must teach something an agent gets wrong
 * without it. The language limits are rendered from the interpreter tables, so
 * that the guide cannot drift from what the parser accepts.
 *
 * Consumed by the MCP `get_workflow_sdk_reference` tool. The object call form
 * and its longer references (`WORKFLOW_SDK_PATTERNS`, `WORKFLOW_RULES`, ...)
 * stay for the consumers that still teach it.
 */
import { NODE_GROUPS_REFERENCE } from './sdk-language';
import {
	SDK_METHODS,
	SAFE_JSON_METHOD_NAMES,
	SAFE_STRING_METHOD_NAMES,
} from '../../ast-interpreter';

const PUBLIC_METHODS = SDK_METHODS.filter((method) => method.public)
	.map((method) => `\`.${method.name}()\``)
	.join(', ');

const SAFE_METHODS = [
	...SAFE_JSON_METHOD_NAMES.map((name) => `\`JSON.${name}()\``),
	...SAFE_STRING_METHOD_NAMES.map((name) => `\`.${name}()\``),
].join(', ');

const NODES_SECTION = `## Nodes

\`\`\`ts
node(type, name, parameters, options)   // trigger(type, name, parameters, options) for the node that starts the workflow
\`\`\`

- \`type\`: copy it from the first lines of the type definition. \`'httpRequest'\` is \`n8n-nodes-base.httpRequest\`, \`'langchain.agent'\` is \`@n8n/n8n-nodes-langchain.agent\`. Nodes of other packages use the full id.
- \`name\`: unique and descriptive ("Fetch Weather Data", not "HTTP Request").
- \`parameters\`: the exact names and nesting of the type definition. Write \`resource\`, \`operation\` and \`mode\` as plain strings. Leave out a parameter that keeps its default.
- \`options\` (optional): \`credentials\`, \`subnodes\`, \`onError\`, \`executeOnce\`, \`alwaysOutputData\`, \`retryOnFail\`, \`maxTries\`, \`waitBetweenTries\`, \`version\`. Leave \`version\` out to get the default version, the one the type definition describes.
- Credentials: \`{ credentials: { slackApi: newCredential('Slack Bot') } }\`. The key is a credential type from the type definition. Never put API keys, tokens or invented credential ids in parameters.
- \`ifElse(name, parameters, options)\`, \`switchCase(...)\`, \`merge(...)\` and \`splitInBatches(...)\` are \`node()\` without the type.
- Do not set node positions. Do not add \`sticky()\` notes unless the user asks for them.

\`\`\`ts
const everyMorning = trigger('scheduleTrigger', 'Every Morning', { rule: { interval: [{ field: 'days', triggerAtHour: 8 }] } });
const fetchOrders = node('httpRequest', 'Fetch Orders', { url: 'https://api.example.com/orders', authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth' }, { credentials: { httpHeaderAuth: newCredential('Orders API') } });
const addTotal = node('set', 'Add Total', { includeOtherFields: true, assignments: [{ name: 'total', value: expr('{{ $json.price * $json.quantity }}'), type: 'number' }] });
const isLargeOrder = ifElse('Is Large Order', { conditions: [{ leftValue: expr('{{ $json.total }}'), operator: { type: 'number', operation: 'gt' }, rightValue: 1000 }] });
const notifySales = node('slack', 'Notify Sales', { resource: 'message', operation: 'post', select: 'channel', channelId: { mode: 'name', value: '#sales' }, text: expr('Large order {{ $json.id }}: {{ $json.total }}') }, { credentials: { slackApi: newCredential('Slack') } });
const archiveOrder = node('googleSheets', 'Archive Order', { resource: 'sheet', operation: 'append', documentId: { mode: 'url', value: placeholder('Google Sheet URL') }, sheetName: { mode: 'name', value: 'Orders' } }, { credentials: { googleSheetsOAuth2Api: newCredential('Google Sheets') } });

export default workflow('Large Order Alerts')
  .add(everyMorning)
  .to(fetchOrders)
  .to(addTotal)
  .to(isLargeOrder.onTrue(notifySales).onFalse(archiveOrder));
\`\`\``;

const WIRING_SECTION = `## Wiring

Declare each node as a \`const\`, then wire them in one \`export default workflow('Name')\` chain. Statements after the \`export default\` are ignored. No imports are needed.

Workflow settings go in the second argument: \`workflow('Daily Report', { settings: { timezone: 'Europe/Berlin' } })\`. The Schedule Trigger has no timezone parameter. It fires in the workflow timezone, so set the IANA zone there when the user gives a local time. Other keys of \`settings\`: \`errorWorkflow\`, \`executionTimeout\`, \`executionOrder\`, \`saveDataErrorExecution\`, \`saveDataSuccessExecution\`, \`saveManualExecutions\`, \`saveExecutionProgress\`, \`callerPolicy\`, \`callerIds\`.

- Sequence: \`.add(a).to(b).to(c)\`. A sub-chain is \`a.to(b)\`. Fan-out to parallel branches: \`.to([b, c])\`.
- IF: \`ifNode.onTrue(x.to(y)).onFalse(z)\`. Each branch is a complete chain. An unwired branch drops its items.
- Switch: \`switchNode.onCase(0, a).onCase(1, b)\`, one case for each rule in order. With parameter \`options: { fallbackOutput: 'extra' }\` the fallback is the case after the last rule.
- Merge: wire each source to its own input. Start each parallel branch with \`.add()\`:
\`\`\`ts
const combine = merge('Combine Results', { mode: 'combine', combineBy: 'combineByPosition' });
export default workflow('Combine')
  .add(start).to(sourceA.to(combine.input(0)))
  .add(start).to(sourceB.to(combine.input(1)))
  .add(combine).to(processResults);
\`\`\`
- Loop over items: \`const loop = splitInBatches('Each Record', { batchSize: 1 });\` then \`.to(loop.onEachBatch(work.to(nextBatch(loop))).onDone(summarize))\`. \`.onDone()\` is optional. The loop itself takes no \`.onError()\`: put it on a node inside the loop.
- Error path: \`.to(fetch.onError(alert))\` sends failed items to \`alert\` and sets \`onError: 'continueErrorOutput'\` for you. One handler for each \`.onError()\` call.
- Other outputs of a multi-output node: \`classifier.output(1).to(b)\`.
- Several triggers: \`.add(triggerA).to(shared).add(triggerB).to(shared)\`. Each trigger starts its own execution, so never copy a chain "for isolation".
- All indices are 0-based: \`.input(0)\`, \`.output(0)\` and \`.onCase(0, ...)\` are the first. N merge sources use inputs 0 to N-1.`;

const PARAMETERS_SECTION = `## Parameter values

- Expression: \`expr('Hello {{ $json.name }}')\`. Variables only work inside \`{{ }}\`. Use single or double quotes for the string, not backticks. \`$json\`, \`$now\` and \`$('Node')\` never appear outside \`{{ }}\`.
- User must fill it in: \`placeholder('Your API URL')\`, directly as the value. Never inside \`expr()\`, an object or an array.
- Value from another node: \`nodeJson(fetchOrders, 'customer.email')\` is \`expr("{{ $('Fetch Orders').item.json.customer.email }}")\`.
- Value that an AI agent supplies to a tool: \`fromAi('recipient', 'Email address of the customer')\`. Optional third argument: \`'string'\` (default), \`'number'\`, \`'boolean'\` or \`'json'\`.
- Conditions of IF, Filter and Switch rules: write the array of conditions. \`combinator: 'and'\` and strict, case-sensitive \`options\` are added for you. Write \`{ conditions: [...], combinator: 'or' }\` or \`{ conditions: [...], options: { caseSensitive: false } }\` only to change them. Leave out \`rightValue\` for \`exists\`, \`notExists\`, \`empty\`, \`notEmpty\`, \`true\` and \`false\`.
- Switch rules: \`rules: { values: [{ outputKey: 'urgent', conditions: [...] }, ...] }\`.
- Edit Fields (Set): \`assignments: [{ name, value, type }]\`. Give \`type\` (\`'number'\`, \`'boolean'\`, \`'array'\`, \`'object'\`) when an expression must not become a string. Set \`includeOtherFields: true\` to keep the incoming fields.
- Resource locator: \`{ mode: 'id' | 'url' | 'name' | 'list', value }\` with the modes of the type definition. Use a real value from a lookup tool when one is available, never an invented id.
- A string with an apostrophe goes in double quotes.`;

const EXPRESSIONS_SECTION = `## Expressions

Code inside \`{{ }}\` is full JavaScript and runs when the workflow runs: \`.map()\`, \`.filter()\`, \`.join()\`, ternaries and \`??\` all work there.

- \`$json\`: the current item from the immediate predecessor only.
- \`$('Node Name').item.json\`: the item of another node that belongs to the current item. \`$('Node Name').all()\` and \`.first()\` read all items or item 0.
- \`$input.item\`, \`$input.all()\`, \`$input.first()\`, \`$binary\`, \`$itemIndex\`, \`$runIndex\`.
- \`$now\`, \`$today\`: Luxon dates, for example \`$now.toISO()\` and \`$today.plus(1, 'days')\`.
- \`$execution.id\`, \`$execution.mode\` ('test' or 'production'), \`$workflow.id\`, \`$workflow.name\`.

Read a named node instead of \`$json\` (\`nodeJson()\` or \`$('Node Name').item.json\`) in these cases:
- in a sub-node of an AI node (model, memory, tool, parser, retriever). A sub-node has no main predecessor;
- after branches join (IF, Switch, Merge), because \`$json\` is only the item that arrives;
- when the value comes from further upstream, or from before a node that replaces the item.

Do not use \`.first()\` for per-item data: every item then gets the value of item 0. Use it only for one global row, such as a settings record.`;

const AI_SECTION = `## AI nodes

Sub-nodes take the same arguments as \`node()\` and go in \`options.subnodes\` of their parent. Factories: \`languageModel\`, \`memory\`, \`tool\`, \`outputParser\`, \`embeddings\`, \`vectorStore\`, \`retriever\`, \`documentLoader\`, \`textSplitter\`, \`reranker\`.

\`\`\`ts
const chatModel = languageModel('langchain.lmChatOpenAi', 'OpenAI Model', {}, { credentials: { openAiApi: newCredential('OpenAI') } });
const sendEmail = tool('gmailTool', 'send_email', { sendTo: fromAi('recipient', 'Email address'), subject: fromAi('subject', 'Email subject'), message: fromAi('body', 'Email content') }, { credentials: { gmailOAuth2: newCredential('Gmail') } });
const replyFormat = outputParser('langchain.outputParserStructured', 'Reply Format', { schemaType: 'fromJson', jsonSchemaExample: '{ "sentiment": "positive", "confidence": 0.95 }' });
const supportAgent = node('langchain.agent', 'Support Agent', { promptType: 'define', text: expr('{{ $json.chatInput }}'), hasOutputParser: true, options: { systemMessage: 'You answer support questions. Use send_email to reply.' } }, { subnodes: { model: chatModel, tools: [sendEmail], outputParser: replyFormat } });
\`\`\`

- Name each tool with a short snake_case action (\`get_email\`, \`mark_as_read\`), without the service name.
- A second model in \`subnodes.model: [primary, fallback]\` is the fallback model. It also needs the parameter \`needsFallback: true\`.`;

const LANGUAGE_SECTION = `## Language limits

Workflow code only describes the graph. It is parsed, never run.

- Allowed: \`const\` declarations, object and array literals, template literals for static strings, spread, ternaries, \`+\` on literals, and these methods: ${PUBLIC_METHODS}, ${SAFE_METHODS}.
- Not allowed: \`let\`, \`var\`, reassignment, destructuring, functions, arrow functions, classes, loops, \`try\`, \`new\`, \`await\`, imports, named exports, \`obj[expr]\`, TypeScript-only syntax such as \`as const\` and type annotations, and globals such as \`Object\`, \`Array\`, \`Math\`, \`Date\`, \`JSON.parse\`, \`console\`. Array and string methods such as \`.map()\`, \`.filter()\`, \`.join()\` and \`.split()\` are not allowed in workflow code. They are allowed inside an expression.
- Anything that must happen when the workflow runs belongs in a node. Use the native node first: Edit Fields (Set) with expressions to shape fields, Filter, IF or Switch, Sort, Remove Duplicates, Aggregate or Summarize, Split Out, Limit, Merge.
- Use a Code node only for a multi-pass algorithm, parsing model output, or a step that needs three or more native nodes. Write it in JavaScript unless the user asks for Python.
- Keep state between runs in a Data Table, or use Remove Duplicates with previous executions to skip items already handled. Use \`$getWorkflowStaticData\` only when the user asks for it: manual runs do not save it.`;

const RULES_SECTION = `## Rules

1. Zero items end a branch: the nodes after it do not run. That is correct for "nothing to do this time". Do not add \`alwaysOutputData: true\` or an IF that checks for items before a loop or filter. Use \`alwaysOutputData: true\` only when an effect must still happen on an empty result (a digest that must send, a "no matches" message). Set it on each node that can emit zero items before that effect. It delivers one item with empty json, so the next node must treat empty json as no rows. Never set it on a node that also has \`onError: 'continueErrorOutput'\`: a failed item then continues on both outputs.
2. A node runs once for each incoming item. Set \`executeOnce: true\` on a node that must run once: a summary message, a report, a lookup that does not depend on the item. For two independent sources, use \`executeOnce: true\` on the second one or run them as parallel branches into a Merge. Chaining them multiplies items.
3. Pick the control flow that fits: \`splitInBatches\` with \`batchSize: 1\` and \`nextBatch\` for a per-item loop with side effects; Filter to drop items; IF for two paths that both do work; Switch for many paths. A Filter or IF only selects items. When the user wants matching items archived, sent or updated, wire that action on the matching path.
4. A node receives only the output of its immediate predecessor. A node that writes, creates or sends returns the response of its API, not the data it received. To add such a step without losing the data: wire it as a parallel branch, place it before the node that produces the data, or read the producer with \`nodeJson()\`.
5. A polling trigger (Gmail Trigger, Outlook Trigger) that feeds a node which creates records must handle each item once, because a poll can deliver an item again. Either mark the item handled in a way the trigger filter excludes (mark as read under an unread filter, move it, or add a label that the trigger query excludes), or keep handled ids in a Data Table: look the id up first, skip known ids, insert the id after the record exists. Wire the mark-as-handled step after the node that creates the record.
6. HTTP Request with an XML, SOAP, CSV or plain-text body: \`sendBody: true\`, \`contentType: 'raw'\`, the payload in \`body\`, and \`rawContentType\` such as \`'text/xml'\`. Use \`jsonBody\` only for valid JSON.
7. Prefer a dedicated integration node over HTTP Request when the search shows one. Follow each \`@builderHint\` in search results and type definitions.
8. After a Webhook trigger, read fields defensively, because clients send them under \`body\` or at the top level: \`expr('{{ $json.body?.email ?? $json.email ?? "" }}')\`. Give each Webhook and Form Trigger a readable \`path\` that is specific to the workflow.
9. Side effects that do not depend on each other (send email, post to chat, write a row, respond to the webhook) branch from the same data. Set \`onError: 'continueRegularOutput'\` on one that must not block the others.`;

/** Sections of the guide, in reading order. */
export const WORKFLOW_SDK_GUIDE_SECTIONS = {
	nodes: NODES_SECTION,
	wiring: WIRING_SECTION,
	parameters: PARAMETERS_SECTION,
	expressions: EXPRESSIONS_SECTION,
	ai: AI_SECTION,
	language: LANGUAGE_SECTION,
	rules: RULES_SECTION,
	groups: NODE_GROUPS_REFERENCE.trim(),
} as const;

export type WorkflowSdkGuideSection = keyof typeof WORKFLOW_SDK_GUIDE_SECTIONS;

/** The full guide: everything an agent needs before it writes workflow code. */
export const WORKFLOW_SDK_GUIDE = [
	'# n8n Workflow SDK',
	...Object.values(WORKFLOW_SDK_GUIDE_SECTIONS),
].join('\n\n');

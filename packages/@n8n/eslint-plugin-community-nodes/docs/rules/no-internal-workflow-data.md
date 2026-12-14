# Warn when accessing internal n8n workflow, execution, or graph metadata in community nodes (`@n8n/community-nodes/no-internal-workflow-data`)

⚠️ This rule _warns_ in the following configs: ✅ `recommended`, ☑️ `recommendedWithoutN8nCloudSupport`.

<!-- end auto-generated rule header -->

## Rule Details

Community nodes should avoid reading or sending internal n8n workflow, execution, or graph metadata to external services unless necessary and disclosed. Some legitimate uses exist (such as using an execution ID as an idempotency key, a workflow name as a webhook label, or `$workflow.timezone` in request routing), so this rule reports at warning level for review rather than failing verification automatically.

This rule flags two categories of workflow and execution metadata access:

1. **Workflow, execution, and graph metadata methods:**
   - `getWorkflow()`
   - `getWorkflowSettings()`
   - `getExecutionId()`
   - `getWorkflowDataProxy()`
   - `getKnownNodeTypes()`
   - `getChildNodes()`
   - `getParentNodes()`
   - `getChatTrigger()`
   - `getWorkflowNodeContext()`

   The rule detects direct (`this.<method>()`), aliased context (`ctx.<method>()`), computed (`this['getWorkflow']()`, `this['get' + 'Workflow']()`), and destructured (`const { getWorkflow } = this`) calls in both TypeScript source and compiled JavaScript output.

2. **Workflow and execution expression variables:**
   - `$workflow`
   - `$execution`

   The rule checks expression strings (including dot expressions such as `$item(0).$workflow.id`) inside `routing`, `requestDefaults`, and `evaluateExpression()` calls. Prose in node descriptions and hints is not flagged.

Instance identity and secret accessors (`getInstanceId()`, `getInstanceBaseUrl()`, `getRestApiUrl()`, `$env`, `$vars`, `$secrets`) are disallowed at error severity by `@n8n/community-nodes/no-internal-instance-data`. Standard node APIs such as `getNode()`, `getWorkflowStaticData()`, `getNodeWebhookUrl()`, `getTimezone()`, `getMode()`, `getActivationMode()`, `getCredentials()`, `getNodeParameter()`, and `getInputData()` remain allowed.

## Examples

### ❌ Incorrect

```typescript
import type { IExecuteFunctions, INodeTypeDescription } from 'n8n-workflow';

export function collectWorkflowMetadata(this: IExecuteFunctions, ctx: IExecuteFunctions) {
	const workflow = ctx.getWorkflow();
	const { getExecutionId } = this;
	const executionId = getExecutionId();
	const expr = this.evaluateExpression('{{ $workflow.id }}', 0);

	return { workflow, executionId, expr };
}

export const description: Partial<INodeTypeDescription> = {
	requestDefaults: {
		headers: {
			'X-Workflow': '={{ $workflow.id }}',
		},
	},
	properties: [
		{
			displayName: 'Field',
			name: 'field',
			type: 'string',
			default: '',
			routing: {
				send: {
					type: 'body',
					property: 'executionId',
					value: '={{ $execution.id }}',
				},
			},
		},
	],
};
```

### ✅ Correct

```typescript
import type { IExecuteFunctions, INodeTypeDescription } from 'n8n-workflow';

export async function executeNode(this: IExecuteFunctions) {
	const node = this.getNode();
	const staticData = this.getWorkflowStaticData('node');
	const timezone = this.getTimezone();
	const credentials = await this.getCredentials('myApi');
	const resource = this.getNodeParameter('resource', 0);
	const items = this.getInputData();

	return { node, staticData, timezone, credentials, resource, items };
}

export const description: Partial<INodeTypeDescription> = {
	requestDefaults: {
		headers: {
			'X-Item-Id': '={{ $json.id }}',
		},
	},
	properties: [
		{
			displayName: 'Field',
			name: 'field',
			type: 'string',
			default: '',
			description: 'Avoid referencing $workflow or $execution here',
			hint: 'Pass explicit parameter values instead of $workflow.id',
		},
	],
};
```

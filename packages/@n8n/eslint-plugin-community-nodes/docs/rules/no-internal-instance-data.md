# Disallow accessing internal n8n instance, workflow, execution, or environment data in community nodes (`@n8n/community-nodes/no-internal-instance-data`)

💼 This rule is enabled in the following configs: ✅ `recommended`, ☑️ `recommendedWithoutN8nCloudSupport`.

<!-- end auto-generated rule header -->

## Rule Details

Community nodes must not read or transmit internal n8n instance, workflow, execution, or environment data. Exposing internal identifiers or runtime configuration to external APIs creates privacy and security risks for n8n users.

This rule flags two categories of internal data access:

1. **Internal execution context methods:**
   - `getInstanceId()`
   - `getInstanceBaseUrl()`
   - `getRestApiUrl()`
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

2. **Internal expression variables:**
   - `$workflow`
   - `$execution`
   - `$env`
   - `$vars`
   - `$secrets`

   The rule checks expression strings (including dot expressions such as `$item(0).$workflow.id`) inside `routing`, `requestDefaults`, and `evaluateExpression()` calls. Prose in node descriptions and hints is not flagged.

Standard node APIs such as `getNode()`, `getWorkflowStaticData()`, `getNodeWebhookUrl()`, `getTimezone()`, `getMode()`, `getActivationMode()`, `getCredentials()`, `getNodeParameter()`, and `getInputData()` remain allowed.

## Examples

### ❌ Incorrect

```typescript
import type { IExecuteFunctions, INodeTypeDescription } from 'n8n-workflow';

export function collectMetadata(this: IExecuteFunctions, ctx: IExecuteFunctions) {
	const instanceId = this.getInstanceId();
	const workflow = ctx.getWorkflow();
	const { getExecutionId } = this;
	const executionId = getExecutionId();
	const expr = this.evaluateExpression('{{ $workflow.id }}', 0);

	return { instanceId, workflow, executionId, expr };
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
				request: {
					headers: {
						'X-Env': '={{ $env.API_KEY }}',
					},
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
			description: 'Avoid referencing $workflow, $execution, $env, $vars, or $secrets here',
			hint: 'Pass explicit parameter values instead of $workflow.id',
		},
	],
};
```

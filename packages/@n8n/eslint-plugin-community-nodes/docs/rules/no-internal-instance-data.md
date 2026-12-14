# Disallow accessing internal n8n instance identity or environment secrets in community nodes (`@n8n/community-nodes/no-internal-instance-data`)

💼 This rule is enabled in the following configs: ✅ `recommended`, ☑️ `recommendedWithoutN8nCloudSupport`.

<!-- end auto-generated rule header -->

## Rule Details

Community nodes must not read or transmit internal n8n instance identity, internal URLs, host environment variables, or secrets. Exposing instance identifiers or runtime secrets to external APIs creates privacy and security risks for n8n users.

This rule flags two categories of internal instance data access:

1. **Instance identity and URL methods:**
   - `getInstanceId()`
   - `getInstanceBaseUrl()`
   - `getRestApiUrl()`

   The rule detects direct (`this.<method>()`), aliased context (`ctx.<method>()`), computed (`this['getInstanceId']()`, `this['get' + 'InstanceId']()`), and destructured (`const { getInstanceId } = this`) calls in both TypeScript source and compiled JavaScript output.

2. **Environment and secret expression variables:**
   - `$env`
   - `$vars`
   - `$secrets`

   The rule checks expression strings (including dot expressions such as `$item(0).$env.API_KEY`) inside `routing`, `requestDefaults`, and `evaluateExpression()` calls. Prose in node descriptions and hints is not flagged.

Workflow and execution metadata accessors (`getWorkflow()`, `getExecutionId()`, `$workflow`, `$execution`, etc.) are checked separately at warning severity by `@n8n/community-nodes/no-internal-workflow-data`. Standard node APIs such as `getNode()`, `getWorkflowStaticData()`, `getNodeWebhookUrl()`, `getTimezone()`, `getMode()`, `getActivationMode()`, `getCredentials()`, `getNodeParameter()`, and `getInputData()` remain allowed.

## Examples

### ❌ Incorrect

```typescript
import type { IExecuteFunctions, INodeTypeDescription } from 'n8n-workflow';

export function collectInstanceData(this: IExecuteFunctions, ctx: IExecuteFunctions) {
	const instanceId = this.getInstanceId();
	const baseUrl = ctx.getInstanceBaseUrl();
	const { getRestApiUrl } = this;
	const restUrl = getRestApiUrl();
	const expr = this.evaluateExpression('{{ $env.API_KEY }}', 0);

	return { instanceId, baseUrl, restUrl, expr };
}

export const description: Partial<INodeTypeDescription> = {
	requestDefaults: {
		headers: {
			'X-Secret': '={{ $secrets.vault.token }}',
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
			description: 'Avoid referencing $env, $vars, or $secrets here',
			hint: 'Use n8n credentials instead of $env.API_KEY',
		},
	],
};
```

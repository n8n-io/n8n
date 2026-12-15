# Runtime credentials

This module is a proof of concept. The API can change.

A runtime credential is a secret value that belongs to one execution. n8n keeps the values encrypted in the execution data. Each value has an alias.

A value comes from one of two sources:

- A trigger rule. The rule removes a field from the trigger output and keeps it under the alias of the rule.
- A call to `setRuntimeCredential(alias, value)` from a node or from a credential.

## Configuration

Set these environment variables on the main, webhook and worker processes:

```sh
N8N_ENV_FEAT_RUNTIME_CREDENTIALS=true
# alias -> where the trigger output holds the value
N8N_SECURITY_SENSITIVE_FIELD_RULES='{"incomingToken":{"nodeType":"*","path":"headers.authorization"}}'
```

`nodeType` is a trigger node type, or `*` for all triggers. `path` is a dot path into the JSON of the trigger item. `[*]` matches all entries of an array.

## Use in a node

```ts
async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
	// A trigger rule gives an array, with one entry for each trigger item that has the field.
	const [incoming] = ((await this.getRuntimeCredential('incomingToken')) ?? []) as string[];

	await this.setRuntimeCredential('downstreamToken', await exchange(incoming));

	// A set value comes back as a JSON value. For example, a Date comes back as a string.
	const token = await this.getRuntimeCredential('downstreamToken');
	// ...
}
```

## Use in a credential

The `authenticate` function of a credential type gets an optional third parameter. Credentials with two parameters continue to work.

```ts
import type { IAuthenticateContext } from 'n8n-workflow';

export class ExampleApi implements ICredentialType {
	name = 'exampleApi';

	displayName = 'Example API';

	properties: INodeProperties[] = [];

	async authenticate(
		_credentials: ICredentialDataDecryptedObject,
		requestOptions: IHttpRequestOptions,
		context?: IAuthenticateContext,
	): Promise<IHttpRequestOptions> {
		let token = await context?.getRuntimeCredential('downstreamToken');
		if (token === undefined) {
			const [incoming] = ((await context?.getRuntimeCredential('incomingToken')) ?? []) as string[];
			token = await exchange(incoming);
			await context?.setRuntimeCredential('downstreamToken', token);
		}

		requestOptions.headers = { ...requestOptions.headers, Authorization: `Bearer ${String(token)}` };
		return requestOptions;
	}
}
```

The HTTP Request node calls `authenticate` when it uses a predefined credential type. Thus a custom credential type is sufficient, and a custom node is not necessary.

A package that compiles against a released `n8n-workflow` does not have the type `IAuthenticateContext`. Declare the type in the package:

```ts
type IAuthenticateContext = {
	getRuntimeCredential(alias: string): Promise<unknown>;
	setRuntimeCredential(alias: string, value: unknown): Promise<void>;
};
```

## Rules for `setRuntimeCredential`

- The value must be a JSON value.
- The alias must not be an alias of a trigger rule. A node cannot replace a value that came from the trigger.
- The alias must not be empty, and it must not be the name of a built-in object property, such as `constructor`.
- A second set with the same alias replaces the first value.
- If the feature is not enabled, the call throws an error.

## Limits

- The values exist only in a full run that starts from the trigger. "Execute step" starts with new execution data and has no values.
- A retry by a different user starts without the values.
- A sub-workflow gets a copy of the values when it starts. A set in the sub-workflow does not change the parent. A later set in the parent does not change the sub-workflow.
- `context` is `undefined` in webhook, poll, trigger and load-options code.
- A credential test has a `context`, but no values. A get gives `undefined`, and a set does nothing.
- The HTTP Request node starts the requests of all its items before the first request ends. Thus the example above can do one exchange for each item, when the exchange is slow.
- OAuth1 and OAuth2 credential types do not call `authenticate`.
- `authenticate` has no n8n HTTP helper. A request from `authenticate` that uses `fetch` does not go through the outbound network rules of n8n.
- The Code node cannot read or set the values.
- Engine v2 does not support runtime credentials.

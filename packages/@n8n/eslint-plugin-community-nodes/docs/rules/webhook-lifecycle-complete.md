# Require webhook trigger nodes to implement the complete webhookMethods lifecycle (checkExists, create, delete) (`@n8n/community-nodes/webhook-lifecycle-complete`)

💼 This rule is enabled in the following configs: ✅ `recommended`, ☑️ `recommendedWithoutN8nCloudSupport`.

<!-- end auto-generated rule header -->

## Rule Details

Webhook-based trigger nodes must implement a complete webhook lifecycle so that
n8n can register, verify, and clean up webhooks on the third-party service.
Missing any of the three methods results in leaked webhooks, duplicated
registrations, or workflows that silently stop firing.

This rule applies to node classes that:

- declare a non-empty `webhooks` array in their `description`, or
- define a `webhookMethods` class property.

For every webhook group inside `webhookMethods` (typically `default`), the
methods `checkExists`, `create`, and `delete` must all be implemented. A method
counts as implemented whether it is written inline or handed over as a
reference or returned by a call, such as `removeWebhook.bind(this)`. Only explicit
`null`, `undefined`, and `void` expressions count as missing values. When a group
spreads another object, only the methods written after the last spread settle
the group: one of those must supply an implementation, while anything the spread
may still replace or fill in is left alone.

Type annotations (`as`, `satisfies`, `!`, type assertions) are read through, so
annotating `description`, `webhookMethods`, a lifecycle group, or an individual
method does not change whether the rule applies.

Polling triggers (trigger nodes without a `webhooks` array and without
`webhookMethods`) are intentionally out of scope.

Restart webhooks (`restartWebhook: true`), such as the resume URL of a
send-and-wait operation, are ignored too. n8n never calls the lifecycle methods
for them. A node whose only webhooks are restart webhooks does not need
`webhookMethods`. A webhook entry that the rule can't read statically, such as a
spread, still counts as a regular webhook.

Some services have no API to register a webhook. The user copies the n8n
webhook URL from the trigger and adds it on the service by hand. For these
webhooks, set `manualSetup: true` on the webhook entry and leave out
`webhookMethods`. The rule ignores these webhooks, like restart webhooks. n8n
still shows the webhook URL and receives requests on it. Use a literal `true`:
the rule can't read a value that is computed or that a later spread can replace.

Do not add `checkExists`, `create`, and `delete` methods that do nothing.
When `checkExists` returns `false`, n8n calls `create` each time the workflow
is activated. Do not register or delete the webhook on the service from other
code, such as `trigger()`: n8n does not call `delete` for these webhooks, so the
service continues to send events after the workflow is deactivated.

n8n can't create a secret for a webhook that the user registers by hand, so
anyone who has the URL can send requests to it. If the service signs its
requests, put the signing secret in a credential and verify the signature in
`webhook()` before you return the payload. Compute the signature from the raw
body (`req.rawBody`), not from the parsed body, and compare with
`timingSafeEqual`. If the service signs a token that holds a hash of the body
(for example a JWT with a `sha256` claim), verify the token, then compare the
hash of the raw body with the claim.

## Examples

### ❌ Incorrect

Webhook trigger without any lifecycle methods:

```typescript
export class MyTrigger implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'My Trigger',
    name: 'myTrigger',
    group: ['trigger'],
    version: 1,
    description: 'Trigger on events',
    defaults: { name: 'My Trigger' },
    inputs: [],
    outputs: ['main'],
    webhooks: [
      { name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' },
    ],
    properties: [],
  };
}
```

Webhook trigger with an incomplete `webhookMethods.default`:

```typescript
export class MyTrigger implements INodeType {
  description: INodeTypeDescription = { /* ... */ };

  webhookMethods = {
    default: {
      async create(this: IHookFunctions): Promise<boolean> { /* ... */ return true; },
      // Missing checkExists and delete
    },
  };
}
```

### ✅ Correct

```typescript
export class MyTrigger implements INodeType {
  description: INodeTypeDescription = { /* ... */ };

  webhookMethods = {
    default: {
      async checkExists(this: IHookFunctions): Promise<boolean> {
        // Return true if the webhook is already registered on the third-party service.
        return true;
      },
      async create(this: IHookFunctions): Promise<boolean> {
        // Register the webhook with the third-party service and persist any IDs.
        return true;
      },
      async delete(this: IHookFunctions): Promise<boolean> {
        // Remove the webhook from the third-party service.
        return true;
      },
    },
  };
}
```

A webhook that the user registers on the service by hand, with a signature
check on each request:

```typescript
import { createHmac, timingSafeEqual } from 'node:crypto';

export class MyTrigger implements INodeType {
  description: INodeTypeDescription = {
    // ...
    credentials: [{ name: 'myServiceApi', required: true }],
    webhooks: [
      {
        name: 'default',
        httpMethod: 'POST',
        responseMode: 'onReceived',
        path: 'webhook',
        manualSetup: true,
      },
    ],
    properties: [
      {
        displayName:
          'Copy the webhook URL above and add it to the webhook settings of your account',
        name: 'notice',
        type: 'notice',
        default: '',
      },
    ],
  };

  async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
    const { signingSecret } = await this.getCredentials<{ signingSecret: string }>(
      'myServiceApi',
    );
    const req = this.getRequestObject();

    const received = Buffer.from(req.header('x-signature') ?? '');
    const expected = Buffer.from(
      createHmac('sha256', signingSecret).update(req.rawBody).digest('hex'),
    );
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      this.getResponseObject().status(401).send('Invalid signature');
      return { noWebhookResponse: true };
    }

    return { workflowData: [this.helpers.returnJsonArray(this.getBodyData())] };
  }
}
```

Handing the methods over as references is equally complete:

```typescript
async function checkExists(this: IHookFunctions): Promise<boolean> { return true; }
async function create(this: IHookFunctions): Promise<boolean> { return true; }
async function removeWebhook(this: IHookFunctions): Promise<boolean> { return true; }

export class MyTrigger implements INodeType {
  description: INodeTypeDescription = { /* ... */ };

  webhookMethods = {
    default: { checkExists, create, delete: removeWebhook },
  };
}
```

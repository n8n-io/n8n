![Banner image](https://user-images.githubusercontent.com/10284570/173569848-c624317f-42b1-45a6-ab09-f0ea3c247648.png)

# @n8n/workflow-sdk

TypeScript SDK to create n8n workflows as compact code for LLMs and automation agents. You describe a workflow with `workflow()`, `n()`, `fields()`, `when()`, `cases()`, and `.to()`. The SDK converts the code to n8n workflow JSON and validates it.

SDK code is a restricted subset of TypeScript. For the full reference (compact builders, language rules, patterns, and expressions), call the `get_workflow_sdk_reference` tool of the n8n MCP server.

## Install

```sh
npm install @n8n/workflow-sdk
```

## Example

```typescript
import { workflow, n, fields } from '@n8n/workflow-sdk';

export default workflow('Fetch posts')
  .to(n('manualTrigger@1', 'Start'))
  .to(n('httpRequest@4.3/GET', 'Fetch Posts', { url: 'https://api.example.com/posts' }))
  .to(n('set@3.4', 'Format', fields({ title: '={{ $json.title }}' }, true)));
```

## Convert code to workflow JSON

n8n reads SDK code with an AST interpreter. The code never runs. `parseWorkflowCodeToBuilder` accepts complete files (including leading `import` statements).

```typescript
import { parseWorkflowCodeToBuilder, validateWorkflowBuilder } from '@n8n/workflow-sdk';

const builder = parseWorkflowCodeToBuilder(code);
const result = validateWorkflowBuilder(builder);
if (!result.ok) {
  console.error(result.blocking);
}
const workflowJson = builder.toJSON();
```

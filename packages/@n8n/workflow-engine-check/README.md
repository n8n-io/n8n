# @n8n/workflow-engine-check

Reports whether a workflow can run on engine v2, and why not.

```ts
import { checkEngineV2Eligibility } from '@n8n/workflow-engine-check';

const { eligible, reasons } = checkEngineV2Eligibility(workflow);
```

To ask about one node type before the node exists, as the editor's node creator does, use `isNodeTypeSupported`. It applies the same rules as the check. For a sub-node, give the connection type that the sub-node connects with:

```ts
import { isNodeTypeSupported } from '@n8n/workflow-engine-check';

isNodeTypeSupported('n8n-nodes-base.formTrigger'); // false
isNodeTypeSupported('@n8n/n8n-nodes-langchain.toolThink', 'ai_tool'); // true
isNodeTypeSupported('@n8n/n8n-nodes-langchain.memoryBufferWindow', 'ai_memory'); // false
```

Engine v2 runs every sub-node of an AI Agent v3 or later, except the sub-nodes in `src/ai-sub-node-denylist.ts`.

The check is pure and synchronous. The editor, the backend and the n8n Assistant can all use it. It depends only on `n8n-workflow`. It must not import `@n8n/engine` or a Node-only module.

The check is an approximation. A workflow that it reports as eligible can still fail at run time, because the engine is the final authority. A rule must never refuse a workflow that engine v2 can run.

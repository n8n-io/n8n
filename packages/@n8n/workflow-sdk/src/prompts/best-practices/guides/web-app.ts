import type { BestPracticesDocument } from '../types';
import { WorkflowTechnique } from '../types';

export class WebAppBestPractices implements BestPracticesDocument {
	readonly technique = WorkflowTechnique.WEB_APP;
	readonly version = '1.0.0';

	private readonly documentation = `# Best Practices: Web App Workflows (SPA via Webhook)

## Flow & Rules
\`n8n-nodes-base.webhook (responseMode: 'responseNode') → [n8n-nodes-base.dataTable → n8n-nodes-base.aggregate] → n8n-nodes-base.code → n8n-nodes-base.respondToWebhook\`
- **Stack:** Alpine.js + Tailwind via CDN (no build step).
- **File-based HTML (REQUIRED >~50 lines):** Put HTML/CSS/JS in \`chunks/<page>.html\`, load via \`readFileSync(join(__dirname, '../chunks/<page>.html'), 'utf8')\`, embed with \`JSON.stringify(html)\` in \`jsCode\`. Never inline large HTML (20KB+) as template literals or string arrays; small static HTML (<50 lines) may use quoted-line arrays + \`.join('\\n')\`.
- **Data injection:** Static needs no placeholder. Dynamic: embed \`<script id="__data" type="application/json">__DATA_PLACEHOLDER__</script>\`, replace with \`Buffer.from(JSON.stringify(d)).toString("base64")\` in \`Code\`, decode UTF-8 client-side (\`atob\` garbles non-ASCII): \`JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(document.getElementById('__data').textContent), (c) => c.charCodeAt(0))))\`. Never put bare \`{{ $json... }}\` in an HTML string param.
- **Multi-route:** Add sibling \`webhook\` triggers for JSON APIs (\`fetch('/webhook/...')\`). HTML: \`respondWith: 'text'\`, \`responseBody: '={{ $json.html }}'\`, header \`Content-Type: text/html; charset=utf-8\`. JSON: \`respondWith: 'allEntries'\`.

## Example
**chunks/dashboard.html:**
\`\`\`html
<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<script src="https://cdn.tailwindcss.com"></script><script defer src="https://cdn.jsdelivr.net/npm/alpinejs@3/dist/cdn.min.js"></script>
</head><body class="p-8" x-data="app()">
<template x-for="i in items" :key="i.id"><div x-text="i.title"></div></template>
<form @submit.prevent="add()"><input x-model="t"><button>Add</button></form>
<script id="__data" type="application/json">__DATA_PLACEHOLDER__</script>
<script>function app(){return{
  items:JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(document.getElementById('__data').textContent),c=>c.charCodeAt(0)))),
  t:'',async add(){if(!this.t.trim())return;const r=await fetch('/webhook/app/items/add',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:this.t})});this.items.push(await r.json());this.t='';}
};}</script></body></html>
\`\`\`

**src/workflow.ts** (sibling GET/update routes: \`operation: 'get'\` or \`'update'\` + \`matchingColumns: ['id']\` → \`allEntries\`):
\`\`\`ts
import { workflow, n, rl } from '@n8n/workflow-sdk';
import { readFileSync } from 'fs';
import { join } from 'path';

const html = readFileSync(join(__dirname, '../chunks/dashboard.html'), 'utf8');
const tbl = rl('name', 'items');

export default workflow('id', 'Item Dashboard')
  .add(n('webhook@2.1', 'GET /app', { httpMethod: 'GET', path: 'app', responseMode: 'responseNode' }))
  .to(n('dataTable@1.1', 'Fetch', { resource: 'row', operation: 'get', dataTableId: tbl, returnAll: true }))
  .to(n('aggregate@1', 'Agg', { aggregate: 'aggregateAllItemData', destinationFieldName: 'data' }))
  .to(n('code@2', 'Build HTML', {
    mode: 'runOnceForAllItems',
    jsCode: 'var d=$input.all()[0].json.data||[];\\nvar b=Buffer.from(JSON.stringify(d)).toString("base64");\\nreturn [{json:{html:' + JSON.stringify(html) + '.replace("__DATA_PLACEHOLDER__",b)}}];',
  }))
  .to(n('respondToWebhook@1.1', 'HTML', {
    respondWith: 'text', responseBody: '={{ $json.html }}',
    options: { responseHeaders: { entries: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }] } },
  }))
  .add(n('webhook@2.1', 'POST /app/items/add', { httpMethod: 'POST', path: 'app/items/add', responseMode: 'responseNode' }))
  .to(n('dataTable@1.1', 'Insert', { resource: 'row', operation: 'insert', dataTableId: tbl, columns: { mappingMode: 'defineBelow', value: { title: '={{ $json.body.title }}', completed: false } } }))
  .to(n('respondToWebhook@1.1', 'Add', { respondWith: 'allEntries' }));
\`\`\`
`;

	getDocumentation(): string {
		return this.documentation;
	}
}

import type { BestPracticesDocument } from '../types';
import { WorkflowTechnique } from '../types';

export class ScrapingAndResearchBestPractices implements BestPracticesDocument {
	readonly technique = WorkflowTechnique.SCRAPING_AND_RESEARCH;
	readonly version = '1.0.0';

	private readonly documentation = `# Best Practices: Scraping & Research Workflows

## Flow
\`Trigger → HTTP Request / Scraping Node → HTML Extract (or AI Agent) → Split In Batches (+ Wait) → Storage\`

## Rules
- **Rate limits (429):** Use HTTP Request batching, \`Wait\` delays, and **"Retry on Fail"**.
- **Memory & timeouts:** Batch ~200 rows via \`Split In Batches\`; prefer built-in nodes over custom \`Code\` (never process huge datasets in one \`Code\` run); raise timeouts via env vars if needed.
- **Pagination:** Manage page counters/exit via \`Set\`/\`IF\`/\`Code\` (prevent missed pages or infinite loops). Track state with \`$runIndex\`, node run indexes, or workflow static data instead of extra \`Code\` nodes.
- **JS-rendered & protected sites:** \`HTTP Request\` + \`HTML\` only fetch initial HTML (empty on async JS sites). For JS-heavy or major sites (LinkedIn, Facebook, Instagram, Twitter/X, Indeed, Glassdoor), use scraping nodes to avoid empty content, blocks, and ToS violations.

## Nodes
- \`n8n-nodes-base.httpRequest\`: Fetch pages/APIs. Check URL/query params/required fields (400); refresh tokens & verify API keys/permissions (auth); batch or **"Retry on Fail"** (429).
- \`n8n-nodes-base.html\`: **Extract HTML Content** on HTTP Request output (fails on JS-rendered pages).
- **Scraping:** \`n8n-nodes-base.phantombuster\`, Apify or BrightData (HTTP Request / community node).
- \`@n8n/n8n-nodes-langchain.agent\`: Autonomous research, summarization, structured extraction with scraping/search/DB tools.
- \`n8n-nodes-base.perplexityTool\`: Agent search tool for sourcing report material.
- \`n8n-nodes-base.splitInBatches\`: ~200-row batches. **CRITICAL:** output \`0\` = **done**, output \`1\` = **loop**.
- \`n8n-nodes-base.splitOut\`: 1-by-1 lists (use \`splitInBatches\` on large datasets).
- \`n8n-nodes-base.wait\` (throttle), \`n8n-nodes-base.set\` (loop state), \`n8n-nodes-base.if\` (validate expressions), \`n8n-nodes-base.code\` (complex transforms/pagination).
- **Storage:** \`n8n-nodes-base.dataTable\`, \`n8n-nodes-base.googleSheets\`, \`n8n-nodes-base.microsoftExcel\`, \`n8n-nodes-base.airtable\`.
`;

	getDocumentation(): string {
		return this.documentation;
	}
}

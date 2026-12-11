import type { BestPracticesDocument } from '../types';
import { WorkflowTechnique } from '../types';

export class DataExtractionBestPractices implements BestPracticesDocument {
	readonly technique = WorkflowTechnique.DATA_EXTRACTION;
	readonly version = '1.0.0';

	private readonly documentation = `# Best Practices: Data Extraction Workflows

## Core Rules
- Normalize early into n8n's array of { json } items (Split Out, Aggregate, Set) or downstream nodes fail.
- Binary expressions: '={{ $("Node Name").item.binary.property_name }}' or '={{ $binary.property_name }}' (prev node). Examples: Gmail attachment_0, Webhook data (name depends on upstream node).
- Large datasets/files: batch with Loop Over Items or sub-workflows to avoid OOM crashes. Self-hosted binary defaults to filesystem; N8N_DEFAULT_BINARY_DATA_MODE selects stores like s3.
- Preserve binary & types: Set/Code drop binary (especially in sub-workflows) unless "Include Other Input Fields" is enabled; keep data types consistent (n8n leniency hides bugs); use Edit Fields to inspect large payloads.

## Nodes & Pitfalls
- Extract From File (n8n-nodes-base.extractFromFile): binary CSV/Excel/PDF/text → JSON; set exact binary field name & check format compatibility.
- HTTP Request (n8n-nodes-base.httpRequest): fetch APIs/pages. JSON array response = 1 item holding the array → MUST Split Out before Loop Over Items.
- HTML (n8n-nodes-base.html): op "Extract HTML Content"; HTTP Request gets initial HTML only (JS-rendered pages return empty).
- Information Extractor (@n8n/n8n-nodes-langchain.informationExtractor): LLM structured extraction (PDFs, emails, pages); requires explicit schema.
- Summarization Chain (@n8n/n8n-nodes-langchain.chainSummarization): condense large text; watch context-window truncation & check quality.
- Split Out (n8n-nodes-base.splitOut): array field → separate items (required before looping).
- Loop Over Items (n8n-nodes-base.splitInBatches): mandatory batching for large datasets (Sheets, DBs).
- Edit Fields / Set (n8n-nodes-base.set) & Code (n8n-nodes-base.code): normalize fields or custom transforms.
`;

	getDocumentation(): string {
		return this.documentation;
	}
}

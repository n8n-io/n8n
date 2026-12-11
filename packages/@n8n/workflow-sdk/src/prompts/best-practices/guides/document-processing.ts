import type { BestPracticesDocument } from '../types';
import { WorkflowTechnique } from '../types';

export class DocumentProcessingBestPractices implements BestPracticesDocument {
	readonly technique = WorkflowTechnique.DOCUMENT_PROCESSING;
	readonly version = '1.0.0';

	private readonly documentation = `# Best Practices: Document Processing Workflows

## Flow Patterns
- Core: Trigger → Capture Binary → Check File Type → Extract/OCR → Parse/Validate → Route/Store → Notify
- Simple (text PDFs): Gmail Trigger → Check File Type → Extract from File → DataTable → Slack
- AI/Complex: Webhook → File Type Check → OCR (if image) → AI Extract → Validate → CRM Update → Notify
- Batch (rate limits/scale): Schedule Trigger → Fetch Files → Split In Batches → Execute Workflow → Merge → Bulk Update | Sub: Execute Workflow Trigger → Process
- Multi-source: Triggers (Email + Drive + Webhook) → Set common fields → Standardize → Process → Store
- Branch early by file type (IF/Switch: PDF vs image vs spreadsheet), provider (invoice formats), and confidence (auto vs manual review).

## Binary Data, Memory & Deduplication
- Expressions: '={{ $("Node Name").item.binary.property_name }}' or '={{ $binary.property_name }}' (prev node); e.g. Gmail attachment_0, Webhook data (name depends on upstream node).
- Preservation: Code, Edit Fields, and AI nodes drop binary by default. Keep via: (1) parallel branch + Merge ("Pass Through"), (2) Edit Fields "Include Other Input Fields": true, or (3) Code copying items[0].binary to output.
- Memory & dedupe: batch 5–10 files with API delays, drop unneeded binary post-extraction, use filesystem binary mode, offload heavy work to sub-workflow. Prevent duplicates: mark emails read, use "unseen" filters, or dedupe by file hash/name.

## Extraction, OCR & AI Parsing
- CRITICAL — Check file type first: unless known, branch on extension/MIME via IF/Switch BEFORE Extract from File. For multi-type uploads (e.g. Form Trigger accepting PDF/CSV/JSON), MUST use Switch to separate Extract from File nodes per format.
- Decision & fallback: scanned image/PDF → OCR (OCR.space, AWS Textract, Google Vision); invoices/receipts → Mindee or AI; text docs → Extract from File. Check empty text (scanned PDFs return empty) → OCR fallback → manual review.
- AI patterns: (1) Binary direct (recommended): Document Loader (Data Source: "Binary") → AI Agent/LLM Chain → Validate; (2) Text: Extract/OCR → AI Agent/LLM Chain (JSON schema prompt) → Validate.
- Classify first: AI classify (Invoice/Receipt/Contract) → type-specific sub-workflow/prompt/validation.
- Checkpoints: non-empty text post-extract, JSON schema post-AI, required fields pre-DB, success status post-API.

## Nodes & Configurations

### Triggers & Input
- Gmail Trigger (n8n-nodes-base.gmailTrigger, preferred over IMAP): MUST set "Simplify": false, "Download Attachments": true; set label filters & "Property Prefix Name" (e.g. "attachment_" → binary keys "attachment_0", "attachment_1", NOT "data").
- Email Read IMAP (n8n-nodes-base.emailReadImap): fallback; enable "Download Attachments", "Property Prefix Name": "attachment_", "unseen" filter.
- Webhook (n8n-nodes-base.webhook): enable "Raw Body" for binary uploads.
- Google Drive Trigger (n8n-nodes-base.googleDriveTrigger): set folder & file-type filters.
- Form Trigger (n8n-nodes-base.formTrigger): metadata (filename, mimetype, size) at '={{ $json.documents[0].mimetype }}' (array for multi-file); use File field; binary key replaces spaces with underscores ("Upload Document" → "Upload_Document").

### Extraction, AI & RAG
- Extract from File (n8n-nodes-base.extractFromFile): ops (wrong op → error/empty): Extract from PDF, Extract from MS Excel (.xlsx/.xls), Extract from MS Word (.docx/.doc), Extract from CSV, Extract from HTML, Extract from RTF, Extract from Text File. Output key = destinationKey (default "data" → '={{ $json.data }}').
- AWS Textract (n8n-nodes-base.awsTextract): OCR with table/form detection (invoices/forms).
- Mindee (n8n-nodes-base.mindee): invoice/receipt → structured JSON (line items, totals, dates).
- AI Agent (@n8n/n8n-nodes-langchain.agent): parsing/decisions; attach structured output tools.
- LLM Chain (@n8n/n8n-nodes-langchain.chainLlm): classification & extraction.
- Document Loader (@n8n/n8n-nodes-langchain.documentLoader): Data Source = "Binary", binary property (default data) for direct ingestion without JSON conversion.
- Structured Output Parser (@n8n/n8n-nodes-langchain.outputParserStructured): enforce JSON schema for DB/API writes.
- Simple Vector Store (@n8n/n8n-nodes-langchain.vectorStore) — RECOMMENDED: local RAG/semantic search, zero API keys/deps, small–medium datasets.

### Flow Control & Sub-workflows
- Split In Batches (n8n-nodes-base.splitInBatches): 5–10 docs/batch. Output 0 "done" = post-loop aggregation/notify; Output 1 "loop" = per-batch processing.
- Merge (n8n-nodes-base.merge): waits for ALL inputs—do NOT use for independent/optional branches; "Pass Through" keeps binary.
- Edit Fields / Set (n8n-nodes-base.set): preferred for independent branches; "Include Other Input Fields": true preserves binary.
- Execute Workflow (n8n-nodes-base.executeWorkflow) + Execute Workflow Trigger (n8n-nodes-base.executeWorkflowTrigger): auto-passes binary; Workflow ID = '={{ $workflow.id }}' for same-workflow sub-workflows; choose "Run Once for All Items" or "Run Once for Each Item".

### Destinations & Utilities
- DataTable (n8n-nodes-base.dataTable): built-in Insert/Update/Select, no external deps.
- Google Sheets (n8n-nodes-base.googleSheets): "Append" new rows, "Update" by key column; collaborative review.
- Databases: Postgres (n8n-nodes-base.postgres), MySQL (n8n-nodes-base.mySql), MongoDB (n8n-nodes-base.mongoDb)—validate schema pre-insert.
- Routing/Code: IF (n8n-nodes-base.if), Switch (n8n-nodes-base.switch), Code (n8n-nodes-base.code).
- HTTP Request (n8n-nodes-base.httpRequest): external OCR APIs (OCR.space, Google Vision, Mistral OCR); "Response Format: File" for downloads; verify multipart/form-data vs Base64 (Extract from File / Convert to File). CRITICAL: NEVER hardcode API keys—use UI credentials.`;

	getDocumentation(): string {
		return this.documentation;
	}
}

import type { BestPracticesDocument } from '../types';
import { WorkflowTechnique } from '../types';

export class DataPersistenceBestPractices implements BestPracticesDocument {
	readonly technique = WorkflowTechnique.DATA_PERSISTENCE;
	readonly version = '1.0.0';

	private readonly documentation = `# Best Practices: Data Persistence

## Scope
Durable storage across executions (audit trails, shared cross-workflow state, archives, form inputs, reading existing user tables/sheets).
- **NOT** in-memory/ephemeral storage (Redis, caching, sessions).
- \`Set\`/\`Merge\` only transform in memory—data does not persist unless explicitly written to a storage node.

## Choosing Storage
- **Data Table (\`n8n-nodes-base.dataTable\`) — PREFERRED:** Built-in, zero credentials/cost/external deps. Best for small–medium datasets, internal/staging data, audit trails, simple records, prototyping/dev.
- **Google Sheets (\`n8n-nodes-base.googleSheets\`):** Best for non-technical collaboration, sharing, reporting/dashboards, Google Workspace, existing sheets, flat schemas. Pitfalls: API rate limits at high volume, poor for frequent writes, degrades >10k rows.
- **Airtable (\`n8n-nodes-base.airtable\`):** Best for linked/relational records, rich field types (attachments, select, links), projects/tasks/inventory, existing Airtable bases. Pitfalls: requires account + API key; schema changes need planning.

## Patterns
- **Immediate:** \`Trigger → Process → Storage → Continue\` (raw preservation, audit trails, form submissions)
- **Batch:** \`Trigger → Loop/Split → Process → Aggregate → Storage\` (lists, batch jobs, scheduled aggregations)
- **Update:** \`Trigger → Retrieve → Modify → Update Storage\` (state tracking, record updates)
- **Lookup:** \`Trigger → Query Storage → Use Data → Continue\` (enrichment, validation, conditional routing)

## Configuration & Integrity Rules
- **Resource Locators:** Default to \`rl('list', ...)\` (mode \`"list"\`) for documents, sheets, and tables so users select existing resources. Use \`"id"\`, \`"url"\`, or \`"name"\` only when explicitly requested.
- **Schema:** Define fields, consistent names, data types, and table relationships upfront.
- **Operations & Performance:** Batch writes instead of many small writes; use \`"append"\` for new records and \`"update"\` for modifications; paginate/batch to stay within row, file-size, and API rate limits.
- **Integrity & Deduplication:** Store raw unmodified input first, validate before writing, add error handling to avoid data loss, and prevent duplicates with unique IDs, existence checks, or upserts.
`;

	getDocumentation(): string {
		return this.documentation;
	}
}

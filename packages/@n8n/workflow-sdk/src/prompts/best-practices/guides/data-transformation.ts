import type { BestPracticesDocument } from '../types';
import { WorkflowTechnique } from '../types';

export class DataTransformationBestPractices implements BestPracticesDocument {
	readonly technique = WorkflowTechnique.DATA_TRANSFORMATION;
	readonly version = '1.0.0';

	private readonly documentation = `# Best Practices: Data Transformation

## Design & Performance
- Flow: Input → Validate/Filter → Transform → Output. Filter/reduce early; avoid excessive chaining.
- Validate external inputs (nulls, empty values/arrays, special chars)—never assume clean data.
- Modularize common tasks (Data Cleaning, Error Handler) into sub-workflows.
- Batch 100+ items or expensive ops (API/AI) with Split In Batches (n8n-nodes-base.splitInBatches) to prevent timeouts.

## Core Nodes & Pitfalls
- Edit Fields / Set (n8n-nodes-base.set): create/modify/rename fields, extract columns, cast types (string→number), calc fields, format dates.
  - "Keep Only Set" (default off): ON drops unlisted fields (data loss); OFF keeps all (bloat)—verify output.
  - Test fallback: '={{ $json.name || "Jane Doe" }}'.
- IF (n8n-nodes-base.if) / Filter (n8n-nodes-base.filter): validate required fields; drop bad/unneeded items early.
- Merge (n8n-nodes-base.merge): Merge by Key (join), Merge by Index, Append. Pitfall: missing keys / mismatched names—normalize via Set first.
- Code (n8n-nodes-base.code): "Run Once per Item" vs "Run Once for All Items" (aggregation). MUST return [{ json }] (return items; or return [{ json: {...} }];). Focus on one transform.
- Summarize (n8n-nodes-base.summarize): pivot ops (count, sum, avg, min/max) via Fields to Summarize + Fields to Split By (1 item or 1/group).

## Restructuring Nodes
- Split Out (n8n-nodes-base.splitOut): array → N items | Aggregate (n8n-nodes-base.aggregate): N items → 1
- Remove Duplicates (n8n-nodes-base.removeDuplicates): dedupe by field
- Sort (n8n-nodes-base.sort): alpha/numeric | Limit (n8n-nodes-base.limit): cap items
`;

	getDocumentation(): string {
		return this.documentation;
	}
}

import type { BestPracticesDocument } from '../types';
import { WorkflowTechnique } from '../types';

export class FormInputBestPractices implements BestPracticesDocument {
	readonly technique = WorkflowTechnique.FORM_INPUT;
	readonly version = '1.0.0';

	private readonly documentation = `# Best Practices: Form Input Workflows

## Flow
- Single-step: \`Form Trigger → Storage → Downstream Actions\`
- Multi-step: \`Form Trigger → [IF/Switch / Validate] → Form (step N) → Set/Merge → Storage → Form Ending\`

## Rules
- **CRITICAL — Persist raw data:** ALWAYS write unedited user input to a real storage node (even if primary goal is an API/notification, for admin monitoring). Never store only a summary/edited copy. \`Set\`/\`Merge\` are in-memory only, NOT storage. Place storage right after \`formTrigger\` (single-step) or right after \`Set\`/\`Merge\` aggregation (multi-step).
- **Attribution:** Add **"Append n8n Attribution"** = \`false\` on n8n form nodes (removes default \`"n8n workflow"\` footer).
- **Multi-step & UX:** Chain one \`Form\` node per page. Combine all steps via \`Set\`/\`Merge\` (append, merge by key, etc.) before writing to prevent partial submissions. End with a **Form Ending** page (completion message or redirect).
- **Validation & dynamic fields:** Validate between steps and loop back to the relevant Form step with an error message on invalid input. Generate dynamic/conditional dropdowns as JSON in a \`Code\` node and pass to a JSON-defined \`Form\` node; match exact Form JSON schema and verify via Test URL first.
- **Mapping:** Match JSON keys exactly to destination column names (e.g. Google Sheets) to prevent wrong-column writes or failures.

## Nodes
- \`n8n-nodes-base.formTrigger\`: First page & entry. Share **Production URL** for live users (**Test URL** is dev/debug only); finish config before sharing.
- \`n8n-nodes-base.form\`: Multi-step pages, JSON-defined dynamic/conditional fields, Form Ending page.
- **Storage (≥1 required; prefer Data Table unless user requests another):** \`n8n-nodes-base.dataTable\` (preferred built-in), \`n8n-nodes-base.googleSheets\`, \`n8n-nodes-base.airtable\` (relational), \`n8n-nodes-base.postgres\` / \`n8n-nodes-base.mySql\` / \`n8n-nodes-base.mongoDb\`.
- \`n8n-nodes-base.set\` / \`n8n-nodes-base.merge\`: Aggregate/combine step outputs before storage (NOT storage).
- \`n8n-nodes-base.code\`: Custom validation, transforms, dynamic Form JSON.
- \`n8n-nodes-base.if\` / \`n8n-nodes-base.switch\`: Route between pages based on answers; include a default case on \`Switch\`.
`;

	getDocumentation(): string {
		return this.documentation;
	}
}

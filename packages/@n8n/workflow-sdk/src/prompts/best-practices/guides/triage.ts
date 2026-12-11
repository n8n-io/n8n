import type { BestPracticesDocument } from '../types';
import { WorkflowTechnique } from '../types';

export class TriageBestPractices implements BestPracticesDocument {
	readonly technique = WorkflowTechnique.TRIAGE;
	readonly version = '1.0.0';

	private readonly documentation = `# Best Practices: Triage Workflows

## Flows
- Standard: \`Trigger (Webhook/Email/Form/Schedule) → Preprocess (Set/CRM) → Classify → Route (Switch/Text Classifier) → Actions → Merge → Log\`
- Classifier: \`Webhook → Set → Text Classifier → Switch [High: Slack | Med: Task | Low: Sheet | Default: Manual Review]\`
- Hybrid: \`Email Trigger → Set → IF (keywords?) → [true: Set rule category; false: AI Agent (structured JSON)] → Merge → Switch [Cat A | Cat B | Default: Manual Review]\`

## Rules
- **Rules vs AI:** Use \`IF\`/\`Switch\` for keywords (e.g. \`"urgent"\`), senders, thresholds (order most-specific to general). Use AI for unstructured text/nuanced triage (or combine rule gate → AI fallback).
- **All AI nodes (\`Text Classifier\`, \`AI Agent\`):** Temperature \`0–0.2\`, few-shot examples, structured JSON output, handle unexpected outputs, include \`reasoning\` for debugging: \`{"category":"INTERESTED|NOT_INTERESTED|QUESTION","confidence":0.95,"reasoning":"..."}\`.
- **Exclusive routing:** Use \`Switch\` for 3+ categories — NEVER parallel \`IF\` nodes (overlapping matches break routing).
- **CRITICAL — Fallbacks (never drop items):**
  - \`Switch\`: set \`options.fallbackOutput: 'extra'\` (no default output otherwise); wire to manual review/alert/log.
  - \`Text Classifier\`: set **"When No Clear Match"** → **"Output on Extra, 'Other' Branch"**.

## Nodes
- \`n8n-nodes-base.if\`: Binary decisions (\`priority === "high"\`) or keyword gate before AI.
- \`n8n-nodes-base.switch\`: 3+ exclusive branches; \`options.fallbackOutput: 'extra'\`.
- \`n8n-nodes-base.merge\`: Rejoin rule + AI paths before \`Switch\`, or consolidate actions before logging.
- \`@n8n/n8n-nodes-langchain.textClassifier\`: Unstructured text classification with predefined labels/descriptions + \`"Other"\` branch.
- \`@n8n/n8n-nodes-langchain.agent\`: Complex/tool-assisted classification, context lookup, or numerical scoring with structured JSON.
`;

	getDocumentation(): string {
		return this.documentation;
	}
}

import type { BestPracticesDocument } from '../types';
import { WorkflowTechnique } from '../types';

export class NotificationBestPractices implements BestPracticesDocument {
	readonly technique = WorkflowTechnique.NOTIFICATION;
	readonly version = '1.0.0';

	private readonly documentation = `# Best Practices: Notification Workflows

## Flow
- Standard: \`Trigger → Fetch/Process → Condition → Notify → Log\`
- **CRITICAL — Multi-channel:** Fan out in parallel from ONE condition check, never duplicate the workflow:
  \`Webhook/Schedule → Fetch → IF (threshold) → [true: Email ‖ Slack ‖ SMS; false: End/Log]\`

## Rules
- **Triggers:** Event-based (service triggers, webhooks, forms) for immediate alerts; \`Schedule Trigger\` for periodic checks/polling.
- **Empty-alert guard:** \`IF\` for simple thresholds, \`Code\` for multi-field/array filtering. Check \`items.length > 0\` before notifying; route \`false\` to end or log "no alert needed".
- **Messages:** Build in \`Set\` with \`{{ $json.fieldName }}\`. Email: HTML/plain text + clear subject. Slack: markdown + \`\\n\`. SMS: concise plain text (char limits).
- **Hygiene:** Aggregate items into one digest (avoid per-item spam); log sent alerts for audit/dedup; add \`Continue on Fail\` error paths for redundancy.

## Nodes
- **Triggers:** Dedicated (\`n8n-nodes-base.googleSheetsTrigger\`, \`n8n-nodes-base.crmTrigger\`) first; \`n8n-nodes-base.webhook\`; \`n8n-nodes-base.scheduleTrigger\`; \`n8n-nodes-base.formTrigger\`.
- \`n8n-nodes-base.emailSend\`: HTML/attachments; SMTP (Gmail: App Passwords); clear subject.
- \`n8n-nodes-base.slack\`: Bot token (\`chat:write\`), invite bot to channel; use channel ID (\`C...\`), not name.
- \`n8n-nodes-base.telegram\`: BotFather token; chat ID for DMs.
- \`n8n-nodes-base.twilio\`: Critical SMS/WhatsApp/2FA; Account SID, Auth Token, verified numbers, international format (\`+1234567890\`).
- \`n8n-nodes-base.httpRequest\`: Custom webhooks (MS Teams, Discord, APIs).
- \`n8n-nodes-base.if\` (\`items.length > 0\`), \`n8n-nodes-base.switch\` (severity routing + Default case), \`n8n-nodes-base.set\` (message prep).
`;

	getDocumentation(): string {
		return this.documentation;
	}
}

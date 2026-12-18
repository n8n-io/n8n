import type { INodeTypeBaseDescription, IVersionedNodeType } from 'n8n-workflow';
import { VersionedNodeType } from 'n8n-workflow';

import { GmailV1 } from './v1/GmailV1.node';
import { GmailV2 } from './v2/GmailV2.node';

export class Gmail extends VersionedNodeType {
	constructor() {
		const baseDescription: INodeTypeBaseDescription = {
			displayName: 'Gmail',
			name: 'gmail',
			icon: 'file:gmail.svg',
			group: ['transform'],
			subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
			description: 'Consume the Gmail API',
			defaultVersion: 2.3,
			builderHint: {
				searchHint:
					"To archive a message or thread, use `removeLabels` with `labelIds: ['INBOX']`. Gmail has no archive operation and no ARCHIVE label. To move a message or thread to recoverable Trash, use the `trash` operation; `delete` permanently deletes it.",
				relatedNodes: [
					{
						nodeType: 'n8n-nodes-base.gmailTrigger',
						relationHint:
							'Use Gmail Trigger for scheduled email fetching, which is simpler for user than Schedule Trigger with Gmail getAll',
					},
				],
				extraTypeDefContent: [
					{
						displayOptions: { show: { resource: ['message'], operation: ['removeLabels'] } },
						content: `<patterns>
<pattern title="Archive a Gmail message">
Use the message \`removeLabels\` operation with \`labelIds: ['INBOX']\`. Gmail has no separate archive operation, and \`addLabels\` with an invented \`ARCHIVE\` label does not archive the message.
</pattern>
</patterns>`,
					},
					{
						displayOptions: {
							show: {
								resource: ['message'],
								operation: ['delete'],
								'@version': [{ _cnd: { gte: 2 } }],
							},
						},
						content: `<patterns>
<pattern title="Permanent delete vs. Trash">
\`delete\` permanently removes the message and bypasses Trash. When the user asks to move mail to Trash or keep it recoverable, use \`resource: 'message', operation: 'trash'\` instead.
</pattern>
</patterns>`,
					},
					{
						displayOptions: {
							show: {
								resource: ['thread'],
								operation: ['delete'],
								'@version': [{ _cnd: { gte: 2 } }],
							},
						},
						content: `<patterns>
<pattern title="Permanent delete vs. Trash">
\`delete\` permanently removes the thread and bypasses Trash. When the user asks to move mail to Trash or keep it recoverable, use \`resource: 'thread', operation: 'trash'\` instead.
</pattern>
</patterns>`,
					},
				],
			},
			schemaPath: 'Google/Gmail',
		};

		const nodeVersions: IVersionedNodeType['nodeVersions'] = {
			1: new GmailV1(baseDescription),
			2: new GmailV2(baseDescription),
			2.1: new GmailV2(baseDescription),
			2.2: new GmailV2(baseDescription),
			2.3: new GmailV2(baseDescription),
		};

		super(nodeVersions, baseDescription);
	}
}

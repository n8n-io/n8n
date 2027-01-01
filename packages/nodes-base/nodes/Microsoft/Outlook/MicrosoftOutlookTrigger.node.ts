import { DateTime } from 'luxon';
import {
	type IPollFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
	NodeConnectionTypes,
} from 'n8n-workflow';

import { getPollResponse } from './trigger/GenericFunctions';
import { properties as messageProperties } from './trigger/MessageDescription';
import { mailboxDescription } from './v2/descriptions';
import { loadOptions } from './v2/methods';

export class MicrosoftOutlookTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Microsoft Outlook Trigger',
		name: 'microsoftOutlookTrigger',
		schemaPath: 'Microsoft/Outlook',
		icon: 'file:outlook.svg',
		group: ['trigger'],
		version: 1,
		description:
			'Fetches emails from Microsoft Outlook and starts the workflow on specified polling intervals.',
		subtitle: '={{"Microsoft Outlook Trigger"}}',
		defaults: {
			name: 'Microsoft Outlook Trigger',
		},
		builderHint: {
			searchHint:
				'When downstream nodes create records (tasks, rows, tickets) per email, make sure each email creates its record once. Poll cursors are best-effort, so the same email can arrive again. Either filter to unread AND mark each email read; or move it out of the watched folder, which works only when Folders to Include limits the trigger to that folder; or track handled message ids in a Data Table: look the id up before creating the record, skip ids already seen, and insert the id after the record is created. An unread filter alone is not enough: if no step marks the email read, it excludes nothing. Wire the mark-as-handled step after the record-creating node, so a failed run never consumes an email without its record.',
			relatedNodes: [
				{
					nodeType: 'n8n-nodes-base.microsoftOutlook',
					relationHint:
						'Mark polled emails as handled after processing (message update with isRead: true, or message move to a folder when Folders to Include limits the trigger) so they are not picked up again',
				},
				{
					nodeType: 'n8n-nodes-base.dataTable',
					relationHint: 'Record handled message ids to skip emails that were already processed',
				},
			],
			extraTypeDefContent: [
				{
					content: `<patterns>
<pattern title="Do not reprocess the same email">
When this trigger feeds an action that creates records (tasks, rows, tickets, messages), ensure each email is handled once: filter to unread emails AND add an Outlook step that marks each email handled — message \`update\` with \`isRead: true\`, or message \`move\` to a processed folder, which works only when Folders to Include limits the trigger to the watched folder — or record handled message ids in a Data Table — look the id up before creating the record, skip ids already seen, insert it after the create succeeds. The unread filter alone changes nothing if no step ever marks the email read. Wire the mark-as-handled step AFTER the record-creating node, so a mid-run failure cannot consume an email without producing its record.
</pattern>
</patterns>`,
				},
			],
		},
		credentials: [
			{
				name: 'microsoftOutlookOAuth2Api',
				required: true,
				displayOptions: {
					show: {
						authentication: ['microsoftOutlookOAuth2Api'],
					},
				},
			},
			{
				name: 'microsoftOAuth2Api',
				required: true,
				displayOptions: {
					show: {
						authentication: ['microsoftOAuth2Api'],
					},
				},
			},
			{
				name: 'microsoftEntraServicePrincipalApi',
				required: true,
				displayOptions: {
					show: {
						authentication: ['microsoftEntraServicePrincipalApi'],
					},
				},
			},
			{
				name: 'microsoftEntraAgentIdApi',
				required: true,
				displayOptions: {
					show: {
						authentication: ['microsoftEntraAgentIdApi'],
					},
				},
			},
		],
		polling: true,
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		properties: [
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Outlook OAuth2',
						value: 'microsoftOutlookOAuth2Api',
					},
					{
						name: 'Microsoft OAuth2 (Graph)',
						value: 'microsoftOAuth2Api',
					},
					{
						name: 'Microsoft Entra Service Principal (App-Only)',
						value: 'microsoftEntraServicePrincipalApi',
						description:
							'App-only access via a Microsoft Entra app registration. Choose which mailbox to act on under "Mailbox".',
					},
					{
						name: 'Microsoft Entra Agent ID',
						value: 'microsoftEntraAgentIdApi',
						description:
							'Access as a Microsoft Entra agent identity. Choose which mailbox to act on under "Mailbox".',
					},
				],
				default: 'microsoftOutlookOAuth2Api',
			},
			...mailboxDescription,
			{
				displayName:
					'Unless restricted by an Application Access Policy (Exchange Online New-ApplicationAccessPolicy), the Mail.Read application permission lets this app read any mailbox in the tenant',
				name: 'servicePrincipalNotice',
				type: 'notice',
				default: '',
				displayOptions: {
					show: {
						authentication: ['microsoftEntraServicePrincipalApi'],
					},
				},
			},
			{
				displayName: 'Trigger On',
				name: 'event',
				type: 'options',
				default: 'messageReceived',
				options: [
					{
						name: 'Message Received',
						value: 'messageReceived',
					},
				],
			},
			...messageProperties,
		],
	};

	methods = { loadOptions };

	async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		const webhookData = this.getWorkflowStaticData('node');

		const now = DateTime.now().toISO();
		const startDate = (webhookData.lastTimeChecked as string) || now;
		// A failure is rethrown so the engine records a failed execution and runs the
		// error workflow. The cursor stays put, so the next poll retries the same window.
		const { items, cursor } = await getPollResponse.call(this, startDate, now);

		webhookData.lastTimeChecked = cursor;

		return items.length ? [items] : null;
	}
}

import type { WorkflowDataCreate } from '@n8n/rest-api-client';

export type DigestFormat = 'priority' | 'bullets' | 'briefing' | 'decide';
export type DigestProvider = 'gmail' | 'outlook';

/** Credential type that each mailbox node uses to read the inbox. */
export const MAILBOX_CREDENTIAL_TYPE: Record<DigestProvider, string> = {
	gmail: 'gmailOAuth2',
	outlook: 'microsoftOutlookOAuth2Api',
};

export const MAILBOX_NODE_TYPE: Record<DigestProvider, string> = {
	gmail: 'n8n-nodes-base.gmail',
	outlook: 'n8n-nodes-base.microsoftOutlook',
};

export const SLACK_CREDENTIAL_TYPE = 'slackOAuth2Api';
export const SLACK_NODE_TYPE = 'n8n-nodes-base.slack';
export const SLACK_NODE_VERSION = 2.3;

/** Where in Slack the digest goes: a channel, or a direct message to one person. */
export interface SlackTarget {
	kind: 'channel' | 'user';
	id: string;
	name: string;
}

export interface DigestCredential {
	id: string;
	name: string;
}

export interface DailyInboxDigestOptions {
	format: DigestFormat;
	/** Time of day the digest runs, in 24-hour clock. */
	hour: number;
	minute: number;
	weekdaysOnly: boolean;
	provider: DigestProvider;
	/** The address the digest goes to by email. */
	recipientEmail: string;
	/** The connected mailbox. It reads the inbox, and it also sends the digest by email. */
	mailboxCredential?: DigestCredential;
	/** The Slack account, once the user adds Slack to the digest. */
	slackCredential?: DigestCredential;
	/** The channel or person the user chose. Without one, the Slack node has no target. */
	slackTarget?: SlackTarget;
	/**
	 * Local development only. The nodes that need an account (the mailbox and Slack) become nodes
	 * that need none: the inbox gives sample emails, and the delivery steps pass the digest on.
	 */
	useSampleNodes?: boolean;
	/**
	 * The steps to put in the workflow. The flow adds them as the user answers, so the canvas grows
	 * with the conversation. Without it, the workflow has the email steps, and no Slack step.
	 */
	shownSteps?: DigestStep[];
}

/**
 * The steps of the workflow. The first four run in a line. The Slack step runs next to the email
 * step, after the digest, and the user adds it when the first workflow is live.
 */
export type DigestStep = 'trigger' | 'read' | 'build' | 'send' | 'slack';

const DIGEST_STEPS: DigestStep[] = ['trigger', 'read', 'build', 'send', 'slack'];
const EMAIL_STEPS: DigestStep[] = ['trigger', 'read', 'build', 'send'];

/** Which step runs after which. */
const DIGEST_CONNECTIONS: Array<[DigestStep, DigestStep]> = [
	['trigger', 'read'],
	['read', 'build'],
	['build', 'send'],
	['build', 'slack'],
];

/** Names of the nodes. They are shown on the canvas, so the caller translates them. */
export type DigestNodeNames = Record<DigestStep, string>;

export const DEFAULT_DIGEST_OPTIONS: DailyInboxDigestOptions = {
	format: 'priority',
	hour: 8,
	minute: 0,
	weekdaysOnly: false,
	provider: 'gmail',
	recipientEmail: '',
};

const NO_UNREAD_TEXT = 'No unread emails right now.';

/** The fields of an email that the digest shows. They differ by provider. */
const EMAIL_FIELDS: Record<DigestProvider, { sender: string; subject: string; preview: string }> = {
	gmail: { sender: 'From', subject: 'Subject', preview: 'snippet' },
	outlook: { sender: 'from?.emailAddress?.address', subject: 'subject', preview: 'bodyPreview' },
};

/**
 * One message for all the unread emails, built in a single step. The format only changes how each
 * email shows for now. A real summary needs an AI node, which the flow does not add yet.
 */
function buildDigestExpression(
	format: DigestFormat,
	provider: DigestProvider,
	readNodeName: string,
): string {
	const fields = EMAIL_FIELDS[provider];
	const bullet = format === 'bullets' ? '• ' : '';
	const showsPreview = format === 'briefing' || format === 'decide';
	const preview = showsPreview ? ` + '\\n' + item.json.${fields.preview}` : '';
	const line = `'${bullet}' + item.json.${fields.sender} + ': ' + item.json.${fields.subject}${preview}`;

	return (
		`={{ $(${JSON.stringify(readNodeName)}).all()` +
		`.filter((item) => item.json.${fields.subject})` +
		`.map((item) => ${line})` +
		`.join('\\n') || '${NO_UNREAD_TEXT}' }}`
	);
}

const NODE_IDS = {
	trigger: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0001',
	read: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0002',
	build: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0003',
	buildField: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0004',
	send: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0005',
	slack: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0006',
};

const SUBJECT = 'Your daily inbox digest';

type WorkflowNode = NonNullable<WorkflowDataCreate['nodes']>[number];

function buildReadNode(provider: DigestProvider, name: string): WorkflowNode {
	if (provider === 'outlook') {
		return {
			id: NODE_IDS.read,
			name,
			type: 'n8n-nodes-base.microsoftOutlook',
			typeVersion: 2,
			position: [240, 0],
			parameters: { resource: 'message', operation: 'getAll', returnAll: false, limit: 10 },
			// An empty inbox still passes one empty item on. Without it, the run stops here.
			alwaysOutputData: true,
		};
	}

	return {
		id: NODE_IDS.read,
		name,
		type: 'n8n-nodes-base.gmail',
		typeVersion: 2.1,
		position: [240, 0],
		parameters: {
			resource: 'message',
			operation: 'getAll',
			returnAll: false,
			limit: 10,
			filters: { readStatus: 'unread' },
		},
		alwaysOutputData: true,
	};
}

/** Emails that stand in for the inbox, with the fields of the provider. */
const SAMPLE_EMAILS: Record<DigestProvider, Array<Record<string, unknown>>> = {
	gmail: [
		{
			From: 'Maya Chen <maya@example.com>',
			Subject: 'Contract needs your signature by Friday',
			snippet: 'Hi, the final version is attached. Can you sign it before the end of the week?',
		},
		{
			From: 'Billing <billing@example.com>',
			Subject: 'Your invoice for November',
			snippet: 'The invoice is ready. It is due in 14 days.',
		},
		{
			From: 'Sam Rivera <sam@example.com>',
			Subject: 'Lunch next week?',
			snippet: 'Are you free on Tuesday? I know a good place.',
		},
	],
	outlook: [
		{
			from: { emailAddress: { address: 'maya@example.com' } },
			subject: 'Contract needs your signature by Friday',
			bodyPreview: 'Hi, the final version is attached. Can you sign it before the end of the week?',
		},
		{
			from: { emailAddress: { address: 'billing@example.com' } },
			subject: 'Your invoice for November',
			bodyPreview: 'The invoice is ready. It is due in 14 days.',
		},
		{
			from: { emailAddress: { address: 'sam@example.com' } },
			subject: 'Lunch next week?',
			bodyPreview: 'Are you free on Tuesday? I know a good place.',
		},
	],
};

/** Stands in for the node that reads the inbox, so a test needs no mailbox. */
function buildSampleReadNode(provider: DigestProvider, name: string): WorkflowNode {
	const emails = SAMPLE_EMAILS[provider].map((json) => ({ json }));

	return {
		id: NODE_IDS.read,
		name,
		type: 'n8n-nodes-base.code',
		typeVersion: 2,
		position: [240, 0],
		parameters: { jsCode: `return ${JSON.stringify(emails)};` },
	};
}

/** Stands in for a delivery node. It passes the digest on, and the run shows it. */
function buildSampleDeliveryNode(
	id: string,
	name: string,
	position: [number, number],
): WorkflowNode {
	return { id, name, type: 'n8n-nodes-base.noOp', typeVersion: 1, position, parameters: {} };
}

/** Gives a mailbox node the connected credential, when there is one. */
function withMailboxCredential(
	node: WorkflowNode,
	{ provider, mailboxCredential }: DailyInboxDigestOptions,
): WorkflowNode {
	if (!mailboxCredential) return node;

	return { ...node, credentials: { [MAILBOX_CREDENTIAL_TYPE[provider]]: mailboxCredential } };
}

/** The Slack node asks for a channel or a user. With no target yet, it shows an empty channel. */
function slackTargetParameters(target?: SlackTarget) {
	const locator = (value: string, name?: string) => ({
		__rl: true,
		mode: 'list',
		value,
		...(name ? { cachedResultName: name } : {}),
	});

	if (target?.kind === 'user') {
		return { select: 'user', user: locator(target.id, target.name) };
	}
	return { select: 'channel', channelId: locator(target?.id ?? '', target?.name) };
}

/** Sends the same digest to Slack, from the digest step and next to the email. */
function buildSlackNode(
	{ slackCredential, slackTarget }: DailyInboxDigestOptions,
	name: string,
): WorkflowNode {
	return {
		id: NODE_IDS.slack,
		name,
		type: SLACK_NODE_TYPE,
		typeVersion: SLACK_NODE_VERSION,
		position: [720, 200],
		parameters: {
			authentication: 'oAuth2',
			resource: 'message',
			operation: 'post',
			...slackTargetParameters(slackTarget),
			text: '={{ $json.digest }}',
			otherOptions: {},
		},
		...(slackCredential ? { credentials: { [SLACK_CREDENTIAL_TYPE]: slackCredential } } : {}),
	};
}

function buildSendNode(
	{ provider, recipientEmail }: DailyInboxDigestOptions,
	name: string,
): WorkflowNode {
	const base = { id: NODE_IDS.send, name, position: [720, 0] as [number, number] };

	if (provider === 'outlook') {
		return {
			...base,
			type: 'n8n-nodes-base.microsoftOutlook',
			typeVersion: 2,
			parameters: {
				resource: 'message',
				operation: 'send',
				toRecipients: recipientEmail,
				subject: SUBJECT,
				bodyContent: '={{ $json.digest }}',
			},
		};
	}

	return {
		...base,
		type: 'n8n-nodes-base.gmail',
		typeVersion: 2.1,
		parameters: {
			resource: 'message',
			operation: 'send',
			sendTo: recipientEmail,
			subject: SUBJECT,
			emailType: 'text',
			message: '={{ $json.digest }}',
		},
	};
}

/** The nodes of every step, in the order of `DIGEST_STEPS`. */
function buildNodes(
	options: DailyInboxDigestOptions,
	names: DigestNodeNames,
): Array<NonNullable<WorkflowDataCreate['nodes']>[number]> {
	const { format, hour, minute, weekdaysOnly, provider } = options;

	return [
		{
			id: NODE_IDS.trigger,
			name: names.trigger,
			type: 'n8n-nodes-base.scheduleTrigger',
			typeVersion: 1.2,
			position: [0, 0],
			parameters: {
				rule: {
					interval: [
						weekdaysOnly
							? {
									field: 'weeks',
									triggerAtDay: [1, 2, 3, 4, 5],
									triggerAtHour: hour,
									triggerAtMinute: minute,
								}
							: { field: 'days', triggerAtHour: hour, triggerAtMinute: minute },
					],
				},
			},
		},
		options.useSampleNodes
			? buildSampleReadNode(provider, names.read)
			: withMailboxCredential(buildReadNode(provider, names.read), options),
		{
			id: NODE_IDS.build,
			name: names.build,
			type: 'n8n-nodes-base.set',
			typeVersion: 3.4,
			position: [480, 0],
			// The digest covers all the emails, so one item goes on to the delivery step.
			executeOnce: true,
			parameters: {
				mode: 'manual',
				assignments: {
					assignments: [
						{
							id: NODE_IDS.buildField,
							name: 'digest',
							type: 'string',
							value: buildDigestExpression(format, provider, names.read),
						},
					],
				},
				options: {},
			},
		},
		options.useSampleNodes
			? buildSampleDeliveryNode(NODE_IDS.send, names.send, [720, 0])
			: withMailboxCredential(buildSendNode(options, names.send), options),
		options.useSampleNodes
			? buildSampleDeliveryNode(NODE_IDS.slack, names.slack, [720, 200])
			: buildSlackNode(options, names.slack),
	];
}

/**
 * The first workflow of the force-the-first-workflow experiment: every day, read the unread
 * emails of the user's mailbox, build a digest and send it. The answers of the flow set the
 * digest format, the run time and cadence, and the mailbox. `shownSteps` limits it to the steps
 * the user has answered so far, and adds the Slack step when the user integrates Slack. A
 * connection needs both of its steps.
 */
export function buildDailyInboxDigestWorkflow(
	options: DailyInboxDigestOptions,
	names: DigestNodeNames,
): WorkflowDataCreate {
	const shown = new Set(options.shownSteps ?? EMAIL_STEPS);
	const connections: NonNullable<WorkflowDataCreate['connections']> = {};

	for (const [from, to] of DIGEST_CONNECTIONS) {
		if (!shown.has(from) || !shown.has(to)) continue;

		// A step with two next steps sends to both from its one output.
		const targets = (connections[names[from]]?.main[0] ?? []).concat({
			node: names[to],
			type: 'main',
			index: 0,
		});
		connections[names[from]] = { main: [targets] };
	}

	return {
		name: 'Daily inbox digest',
		settings: { executionOrder: 'v1' },
		nodes: buildNodes(options, names).filter((_, index) => shown.has(DIGEST_STEPS[index])),
		connections,
	};
}

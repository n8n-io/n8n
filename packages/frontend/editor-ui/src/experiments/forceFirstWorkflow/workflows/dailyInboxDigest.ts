import type { WorkflowDataCreate } from '@n8n/rest-api-client';

export type DigestFormat = 'priority' | 'bullets' | 'briefing' | 'decide';
export type DigestProvider = 'gmail' | 'outlook';
export type DigestDestination = 'email' | 'slack';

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
	/** Where the digest goes: the user's email, or a Slack channel. */
	destination: DigestDestination;
	/** The address the digest goes to by email. */
	recipientEmail: string;
	/** The connected mailbox. It reads the inbox, and it also sends the digest by email. */
	mailboxCredential?: DigestCredential;
	slackCredential?: DigestCredential;
	/** The channel or person the user chose. Without one, the Slack node has no target. */
	slackTarget?: SlackTarget;
	/**
	 * The steps to put in the workflow. The flow adds them as the user answers, so the canvas grows
	 * with the conversation. Without it, the workflow has every step.
	 */
	shownSteps?: DigestStep[];
}

/** The steps of the workflow, in the order they run. */
export type DigestStep = 'trigger' | 'read' | 'build' | 'send';

const DIGEST_STEPS: DigestStep[] = ['trigger', 'read', 'build', 'send'];

/** Names of the nodes. They are shown on the canvas, so the caller translates them. */
export type DigestNodeNames = Record<DigestStep, string>;

export const DEFAULT_DIGEST_OPTIONS: DailyInboxDigestOptions = {
	format: 'priority',
	hour: 8,
	minute: 0,
	weekdaysOnly: false,
	provider: 'gmail',
	destination: 'email',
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

function buildSendNode(
	{ provider, destination, recipientEmail, slackCredential, slackTarget }: DailyInboxDigestOptions,
	name: string,
): WorkflowNode {
	const base = { id: NODE_IDS.send, name, position: [720, 0] as [number, number] };

	if (destination === 'slack') {
		return {
			...base,
			type: SLACK_NODE_TYPE,
			typeVersion: SLACK_NODE_VERSION,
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
		withMailboxCredential(buildReadNode(provider, names.read), options),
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
		options.destination === 'email'
			? withMailboxCredential(buildSendNode(options, names.send), options)
			: buildSendNode(options, names.send),
	];
}

/**
 * The first workflow of the force-the-first-workflow experiment: every day, read the unread
 * emails of the user's mailbox, build a digest and send it. The answers of the flow set the
 * digest format, the run time and cadence, and the mailbox. `shownSteps` limits it to the steps
 * the user has answered so far. A connection needs both of its steps.
 */
export function buildDailyInboxDigestWorkflow(
	options: DailyInboxDigestOptions,
	names: DigestNodeNames,
): WorkflowDataCreate {
	const shown = new Set(options.shownSteps ?? DIGEST_STEPS);
	const connections: NonNullable<WorkflowDataCreate['connections']> = {};

	DIGEST_STEPS.forEach((step, index) => {
		const next = DIGEST_STEPS[index + 1];
		if (next && shown.has(step) && shown.has(next)) {
			connections[names[step]] = { main: [[{ node: names[next], type: 'main', index: 0 }]] };
		}
	});

	return {
		name: 'Daily inbox digest',
		settings: { executionOrder: 'v1' },
		nodes: buildNodes(options, names).filter((_, index) => shown.has(DIGEST_STEPS[index])),
		connections,
	};
}

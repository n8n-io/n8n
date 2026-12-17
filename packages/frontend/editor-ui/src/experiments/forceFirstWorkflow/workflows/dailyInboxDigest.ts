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

/**
 * The AI step uses Gateway credits, so the user needs no key of their own. The cheapest model of
 * the Flash-Lite tier does the work, because a digest is a short text. Change the model here.
 */
export const AI_NODE_TYPE = '@n8n/n8n-nodes-langchain.googleGemini';
export const AI_NODE_VERSION = 1.2;
export const AI_CREDENTIAL_TYPE = 'googlePalmApi';
export const AI_MODEL = 'models/gemini-3.1-flash-lite';

/** The formats that an AI step writes. The bullet list needs none. */
export function usesAi(format: DigestFormat): boolean {
	return format !== 'bullets';
}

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
	 * The step that reads the inbox stands in as a node that needs no account. The flow shows it
	 * before the user picks a mailbox, so the canvas has its final shape and the nodes do not move
	 * when the user answers.
	 */
	placeholderRead?: boolean;
	/**
	 * The steps to put in the workflow. The flow adds them as the user answers, so the canvas grows
	 * with the conversation. Without it, the workflow has the email steps, and no Slack step.
	 */
	shownSteps?: DigestStep[];
}

/**
 * The steps of the workflow. They run in a line, and the AI step comes only for the formats that
 * an AI writes. The Slack step runs next to the email step, after the digest, and the user adds it
 * when the first workflow is live.
 */
export type DigestStep = 'trigger' | 'read' | 'build' | 'ai' | 'send' | 'slack';

const DIGEST_STEPS: DigestStep[] = ['trigger', 'read', 'build', 'ai', 'send', 'slack'];

/** Which step runs after which. The delivery steps follow the AI step, or the digest without it. */
function digestConnections(withAi: boolean): Array<[DigestStep, DigestStep]> {
	const last: DigestStep = withAi ? 'ai' : 'build';
	const toTheAiStep: Array<[DigestStep, DigestStep]> = withAi ? [['build', 'ai']] : [];

	return [['trigger', 'read'], ['read', 'build'], ...toTheAiStep, [last, 'send'], [last, 'slack']];
}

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

/** What the AI step is told to do with the list of emails, for each format that it writes. */
const AI_INSTRUCTIONS: Record<Exclude<DigestFormat, 'bullets'>, string> = {
	priority: `You sort a person's unread emails. Each email has a sender, a subject and a short preview. Group them under three headings: Needs a reply, Worth reading, Can wait. Put one email on each line: the sender, then a few words about it. Leave out a heading that has no emails. Write plain text. If the list says there are no unread emails, answer exactly: ${NO_UNREAD_TEXT}`,
	briefing: `You write a short briefing for a person's unread emails. Each email has a sender, a subject and a short preview. Write 3 to 5 sentences of plain text. Start with what needs a reply. If the list says there are no unread emails, answer exactly: ${NO_UNREAD_TEXT}`,
	decide: `You write a daily digest of a person's unread emails. Each email has a sender, a subject and a short preview. Choose the form that fits these emails best: a list grouped under Needs a reply, Worth reading and Can wait, or a short briefing of 3 to 5 sentences. Write plain text. If the list says there are no unread emails, answer exactly: ${NO_UNREAD_TEXT}`,
};

/** The fields of an email that the digest shows. They differ by provider. */
const EMAIL_FIELDS: Record<DigestProvider, { sender: string; subject: string; preview: string }> = {
	gmail: { sender: 'From', subject: 'Subject', preview: 'snippet' },
	// The node returns the simplified output, where `from` is the address of the sender.
	outlook: { sender: 'from', subject: 'subject', preview: 'bodyPreview' },
};

/**
 * One message for all the unread emails, built in a single step. The bullet list is the digest. For
 * the other formats this is the list that the AI step reads, so each email comes with its preview.
 */
function buildDigestExpression(
	format: DigestFormat,
	provider: DigestProvider,
	readNodeName: string,
): string {
	const fields = EMAIL_FIELDS[provider];
	const bullet = format === 'bullets' ? '• ' : '';
	const preview = usesAi(format) ? ` + '\\n' + item.json.${fields.preview}` : '';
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
	ai: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0007',
};

// The nodes run from left to right. The delivery steps move one place to the right for the AI step.
const COLUMN_WIDTH = 240;
const deliveryColumn = (withAi: boolean) => (withAi ? 4 : 3) * COLUMN_WIDTH;

/**
 * The text that the delivery steps send. The AI step puts it in `mergedResponse`. If that step
 * fails, for example when the credits are used up, or it answers with no text, the digest goes
 * out as the plain list. A failed step passes on an error item, so the list comes from the step
 * that builds it.
 */
const deliveredText = (withAi: boolean, buildName: string) =>
	withAi
		? `={{ $json.mergedResponse || $(${JSON.stringify(buildName)}).first().json.digest }}`
		: '={{ $json.digest }}';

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
			parameters: {
				resource: 'message',
				operation: 'getAll',
				returnAll: false,
				limit: 10,
				filtersUI: { values: { filterBy: 'filters', filters: { readStatus: 'unread' } } },
			},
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
			from: 'maya@example.com',
			subject: 'Contract needs your signature by Friday',
			bodyPreview: 'Hi, the final version is attached. Can you sign it before the end of the week?',
		},
		{
			from: 'billing@example.com',
			subject: 'Your invoice for November',
			bodyPreview: 'The invoice is ready. It is due in 14 days.',
		},
		{
			from: 'sam@example.com',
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

const SAMPLE_AI_TEXT: Record<Exclude<DigestFormat, 'bullets'>, string> = {
	priority:
		'Needs a reply\n- Maya Chen: Contract needs your signature by Friday\n\nWorth reading\n- Billing: Your invoice for November\n\nCan wait\n- Sam Rivera: Lunch next week?',
	briefing:
		'You have three new emails. Maya Chen needs your signature on a contract by Friday. Billing sent your invoice for November. Sam Rivera asks about lunch next week.',
	decide:
		'You have three new emails. Maya Chen needs your signature on a contract by Friday. Billing sent your invoice for November. Sam Rivera asks about lunch next week.',
};

/** Stands in for the AI step, so a local test needs no Gateway. */
function buildSampleAiNode(format: DigestFormat, name: string): WorkflowNode {
	const text = format === 'bullets' ? '' : SAMPLE_AI_TEXT[format];

	return {
		id: NODE_IDS.ai,
		name,
		type: 'n8n-nodes-base.code',
		typeVersion: 2,
		position: [720, 0],
		parameters: {
			jsCode: `return [{ json: { ...$input.first().json, mergedResponse: ${JSON.stringify(text)} } }];`,
		},
	};
}

/** The step that writes the digest. It uses Gateway credits, so it needs no credential of the user. */
function buildAiNode(format: DigestFormat, name: string): WorkflowNode {
	return {
		id: NODE_IDS.ai,
		name,
		type: AI_NODE_TYPE,
		typeVersion: AI_NODE_VERSION,
		position: [720, 0],
		// One call writes the digest of all the emails.
		executeOnce: true,
		// A failed call passes the plain list on, so the digest is never empty.
		onError: 'continueRegularOutput',
		parameters: {
			resource: 'text',
			operation: 'message',
			modelId: { __rl: true, mode: 'id', value: AI_MODEL },
			messages: { values: [{ content: '={{ $json.digest }}', role: 'user' }] },
			simplify: true,
			jsonOutput: false,
			builtInTools: {},
			options: {
				systemMessage: format === 'bullets' ? '' : AI_INSTRUCTIONS[format],
				includeMergedResponse: true,
			},
		},
		credentials: { [AI_CREDENTIAL_TYPE]: { id: null, name: '', __aiGatewayManaged: true } },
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

/** Sends the same digest to Slack, from the last step of the digest and next to the email. */
function buildSlackNode(
	{ slackCredential, slackTarget, format }: DailyInboxDigestOptions,
	name: string,
	buildName: string,
): WorkflowNode {
	const withAi = usesAi(format);

	return {
		id: NODE_IDS.slack,
		name,
		type: SLACK_NODE_TYPE,
		typeVersion: SLACK_NODE_VERSION,
		position: [deliveryColumn(withAi), 200],
		parameters: {
			authentication: 'oAuth2',
			resource: 'message',
			operation: 'post',
			...slackTargetParameters(slackTarget),
			text: deliveredText(withAi, buildName),
			otherOptions: {},
		},
		...(slackCredential ? { credentials: { [SLACK_CREDENTIAL_TYPE]: slackCredential } } : {}),
	};
}

function buildSendNode(
	{ provider, recipientEmail, format }: DailyInboxDigestOptions,
	name: string,
	buildName: string,
): WorkflowNode {
	const withAi = usesAi(format);
	const base = {
		id: NODE_IDS.send,
		name,
		position: [deliveryColumn(withAi), 0] as [number, number],
	};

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
				bodyContent: deliveredText(withAi, buildName),
				// The digest is plain text with line breaks. The node sends HTML otherwise.
				additionalFields: { bodyContentType: 'Text' },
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
			message: deliveredText(withAi, buildName),
		},
	};
}

/** The nodes of every step, in the order of `DIGEST_STEPS`. */
function buildNodes(
	options: DailyInboxDigestOptions,
	names: DigestNodeNames,
): Array<NonNullable<WorkflowDataCreate['nodes']>[number]> {
	const { format, hour, minute, weekdaysOnly, provider } = options;
	const deliveryX = deliveryColumn(usesAi(format));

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
		options.useSampleNodes || options.placeholderRead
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
		options.useSampleNodes ? buildSampleAiNode(format, names.ai) : buildAiNode(format, names.ai),
		options.useSampleNodes
			? buildSampleDeliveryNode(NODE_IDS.send, names.send, [deliveryX, 0])
			: withMailboxCredential(buildSendNode(options, names.send, names.build), options),
		options.useSampleNodes
			? buildSampleDeliveryNode(NODE_IDS.slack, names.slack, [deliveryX, 200])
			: buildSlackNode(options, names.slack, names.build),
	];
}

/**
 * The settings of the workflow. The schedule runs in the time zone of the user, because the time
 * questions show times of the browser. Without a time zone, the schedule runs in the one of the
 * instance.
 */
export function digestSettings(): NonNullable<WorkflowDataCreate['settings']> {
	return { executionOrder: 'v1', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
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
	const withAi = usesAi(options.format);
	const shown = new Set<DigestStep>(
		options.shownSteps ?? [
			'trigger',
			'read',
			'build',
			...(withAi ? (['ai'] as const) : []),
			'send',
		],
	);
	// The bullet list has no AI step, whatever the caller asks for.
	if (!withAi) shown.delete('ai');
	const connections: NonNullable<WorkflowDataCreate['connections']> = {};

	for (const [from, to] of digestConnections(withAi)) {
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
		settings: digestSettings(),
		nodes: buildNodes(options, names).filter((_, index) => shown.has(DIGEST_STEPS[index])),
		connections,
	};
}

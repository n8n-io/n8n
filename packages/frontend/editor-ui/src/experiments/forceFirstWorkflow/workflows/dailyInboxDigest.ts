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

/**
 * The run before this one, as an expression. The digest shows the Slack messages that came after
 * it, so no message is missed between two runs and none shows twice. On a Monday the schedule for
 * weekdays only ran last on Friday.
 */
export function previousRunExpression({
	hour,
	minute,
	weekdaysOnly,
}: Pick<DailyInboxDigestOptions, 'hour' | 'minute' | 'weekdaysOnly'>): string {
	const days = weekdaysOnly ? '$today.weekday === 1 ? 3 : 1' : '1';
	return `$today.minus({ days: ${days} }).set({ hour: ${hour}, minute: ${minute} })`;
}

/**
 * What the digest reads from Slack. The token of the Slack credential acts as the user, so the
 * search finds the messages that the user can see. `to:me` finds the direct messages to the user,
 * and `<@id>` finds the messages that mention them. `after:` takes a date and excludes it, so the
 * search starts on the day of the previous run. The digest then drops the older messages.
 */
const slackSince = (previousRun: string) =>
	`${previousRun}.minus({ days: 1 }).toFormat('yyyy-MM-dd')`;
const slackDmsQuery = (previousRun: string) => `={{ 'to:me after:' + ${slackSince(previousRun)} }}`;
const slackMentionsQuery = (previousRun: string, accountName: string) =>
	`={{ '<@' + $(${JSON.stringify(accountName)}).first().json.user_id + '> after:' + ${slackSince(previousRun)} }}`;
const SLACK_SEARCH_LIMIT = 20;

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
	/**
	 * The Slack account, once the user adds Slack to the digest. The digest then reads the direct
	 * messages and the mentions of the user, and it goes to the user in Slack too.
	 */
	slackCredential?: DigestCredential;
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
 * an AI writes. The user adds the Slack step when the first workflow is live. It reads Slack after
 * the inbox, and it sends the digest to Slack next to the email.
 */
export type DigestStep = 'trigger' | 'read' | 'build' | 'ai' | 'send' | 'slack';

/** The nodes of the Slack step: three read Slack before the digest, and one sends the digest. */
type SlackNode = 'slackAccount' | 'slackDms' | 'slackMentions';
type DigestNode = DigestStep | SlackNode;

const SLACK_READ_NODES: SlackNode[] = ['slackAccount', 'slackDms', 'slackMentions'];

/** The step that shows each node. */
const STEP_OF_NODE: Record<DigestNode, DigestStep> = {
	trigger: 'trigger',
	read: 'read',
	slackAccount: 'slack',
	slackDms: 'slack',
	slackMentions: 'slack',
	build: 'build',
	ai: 'ai',
	send: 'send',
	slack: 'slack',
};

/**
 * Which node runs after which. With Slack, the Slack messages are read between the inbox and the
 * digest. The delivery steps follow the AI step, or the digest without it.
 */
function digestConnections(withAi: boolean, withSlack: boolean): Array<[DigestNode, DigestNode]> {
	const last: DigestNode = withAi ? 'ai' : 'build';
	const toTheAiStep: Array<[DigestNode, DigestNode]> = withAi ? [['build', 'ai']] : [];
	const toTheDigest: Array<[DigestNode, DigestNode]> = withSlack
		? [
				['read', 'slackAccount'],
				['slackAccount', 'slackDms'],
				['slackDms', 'slackMentions'],
				['slackMentions', 'build'],
			]
		: [['read', 'build']];

	return [['trigger', 'read'], ...toTheDigest, ...toTheAiStep, [last, 'send'], [last, 'slack']];
}

/** Names of the nodes. They are shown on the canvas, so the caller translates them. */
export type DigestNodeNames = Record<DigestNode, string>;

export const DEFAULT_DIGEST_OPTIONS: DailyInboxDigestOptions = {
	format: 'priority',
	hour: 8,
	minute: 0,
	weekdaysOnly: false,
	provider: 'gmail',
	recipientEmail: '',
};

const NO_UNREAD_TEXT = 'No unread emails right now.';
const NOTHING_NEW_TEXT = 'Nothing new in your inbox or in Slack right now.';

/** What the AI step is told to do with the list of emails, for each format that it writes. */
const AI_INSTRUCTIONS: Record<Exclude<DigestFormat, 'bullets'>, string> = {
	priority: `You sort a person's unread emails. Each email has a sender, a subject and a short preview. Group them under three headings: Needs a reply, Worth reading, Can wait. Put one email on each line: the sender, then a few words about it. Leave out a heading that has no emails. Write plain text. If the list says there are no unread emails, answer exactly: ${NO_UNREAD_TEXT}`,
	briefing: `You write a short briefing for a person's unread emails. Each email has a sender, a subject and a short preview. Write 3 to 5 sentences of plain text. Start with what needs a reply. If the list says there are no unread emails, answer exactly: ${NO_UNREAD_TEXT}`,
	decide: `You write a daily digest of a person's unread emails. Each email has a sender, a subject and a short preview. Choose the form that fits these emails best: a list grouped under Needs a reply, Worth reading and Can wait, or a short briefing of 3 to 5 sentences. Write plain text. If the list says there are no unread emails, answer exactly: ${NO_UNREAD_TEXT}`,
};

/** With Slack, the list also has the Slack messages, and the AI step is told how to read them. */
const SLACK_AI_INSTRUCTIONS = `The list can also have Slack messages: direct messages to the person and messages that mention them. A Slack message starts with "Slack," and the name of the sender. Treat a Slack message like an email, and say that it comes from Slack. If the list says there is nothing new, answer exactly: ${NOTHING_NEW_TEXT}`;

function aiInstructions(format: Exclude<DigestFormat, 'bullets'>, withSlack: boolean): string {
	return withSlack
		? `${AI_INSTRUCTIONS[format]} ${SLACK_AI_INSTRUCTIONS}`
		: AI_INSTRUCTIONS[format];
}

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
	options: DailyInboxDigestOptions,
	names: DigestNodeNames,
	withSlack: boolean,
): string {
	const { format, provider } = options;
	const fields = EMAIL_FIELDS[provider];
	const bullet = format === 'bullets' ? '• ' : '';
	const preview = usesAi(format) ? ` + '\\n' + item.json.${fields.preview}` : '';
	const line = `'${bullet}' + item.json.${fields.sender} + ': ' + item.json.${fields.subject}${preview}`;
	const emails =
		`$(${JSON.stringify(names.read)}).all()` +
		`.filter((item) => item.json.${fields.subject})` +
		`.map((item) => ${line})`;

	if (!withSlack) return `={{ ${emails}.join('\\n') || '${NO_UNREAD_TEXT}' }}`;

	// A direct message that mentions the user is in both searches. It shows once. A Slack `ts` is
	// the time of the message in seconds.
	const slack =
		`[...$(${JSON.stringify(names.slackDms)}).all(), ...$(${JSON.stringify(names.slackMentions)}).all()]` +
		'.filter((item, index, all) => item.json.permalink && ' +
		`Number(item.json.ts) * 1000 > ${previousRunExpression(options)}.toMillis() && ` +
		'all.findIndex((other) => other.json.permalink === item.json.permalink) === index)' +
		`.map((item) => '${bullet}Slack, ' + item.json.username + ': ' + String(item.json.text).slice(0, 300))`;

	return `={{ [...${emails}, ...${slack}].join('\\n') || '${NOTHING_NEW_TEXT}' }}`;
}

const NODE_IDS = {
	trigger: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0001',
	read: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0002',
	build: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0003',
	buildField: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0004',
	send: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0005',
	slack: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0006',
	ai: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0007',
	slackAccount: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0008',
	slackDms: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0009',
	slackMentions: '5f1d5c0e-6d1a-4f0e-9a51-0c2b6f6a0010',
};

// The nodes run from left to right. The steps after the inbox move to the right for the Slack
// nodes that read Slack, and the delivery steps move one more place for the AI step.
const COLUMN_WIDTH = 240;
const slackShift = (withSlack: boolean) => (withSlack ? SLACK_READ_NODES.length : 0);
const column = (index: number, withSlack: boolean) =>
	(index + slackShift(withSlack)) * COLUMN_WIDTH;
const deliveryColumn = (withAi: boolean, withSlack: boolean) => column(withAi ? 4 : 3, withSlack);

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
			// The messages of the whole mailbox include Junk Email and Deleted Items. The inbox folder
			// gives the same mail as the Gmail node, and `inbox` is a well-known folder name.
			parameters: {
				resource: 'folderMessage',
				operation: 'getAll',
				folderId: { __rl: true, mode: 'id', value: 'inbox' },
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
			// Only the inbox, so archived mail, such as newsletters that a filter moved, stays out.
			filters: { readStatus: 'unread', labelIds: ['INBOX'] },
		},
		alwaysOutputData: true,
	};
}

/** Stands in for the step that reads the inbox, until the user picks a mailbox. It needs no account. */
function buildPlaceholderReadNode(name: string): WorkflowNode {
	return {
		id: NODE_IDS.read,
		name,
		type: 'n8n-nodes-base.code',
		typeVersion: 2,
		position: [240, 0],
		parameters: { jsCode: 'return $input.all();' },
	};
}

/** The step that writes the digest. It uses Gateway credits, so it needs no credential of the user. */
function buildAiNode(format: DigestFormat, name: string, withSlack: boolean): WorkflowNode {
	return {
		id: NODE_IDS.ai,
		name,
		type: AI_NODE_TYPE,
		typeVersion: AI_NODE_VERSION,
		position: [column(3, withSlack), 0],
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
				systemMessage: format === 'bullets' ? '' : aiInstructions(format, withSlack),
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

const slackCredentials = (slackCredential?: DigestCredential) =>
	slackCredential ? { credentials: { [SLACK_CREDENTIAL_TYPE]: slackCredential } } : {};

/**
 * The nodes that read Slack. Each one runs once, and a failure passes on, so the email digest
 * still goes out when Slack does not answer.
 */
function buildSlackReadNodes(
	options: DailyInboxDigestOptions,
	names: DigestNodeNames,
): Record<SlackNode, WorkflowNode> {
	const { slackCredential } = options;
	const previousRun = previousRunExpression(options);
	const shared = {
		executeOnce: true,
		alwaysOutputData: true,
		onError: 'continueRegularOutput',
	} as const;
	const search = (query: string) => ({
		authentication: 'oAuth2',
		resource: 'message',
		operation: 'search',
		query,
		sort: 'desc',
		returnAll: false,
		limit: SLACK_SEARCH_LIMIT,
		options: {},
	});

	return {
		// The Slack node has no operation that returns the user's own ID, so this asks Slack directly.
		slackAccount: {
			id: NODE_IDS.slackAccount,
			name: names.slackAccount,
			type: 'n8n-nodes-base.httpRequest',
			typeVersion: 4.2,
			position: [column(2, false), 0],
			...shared,
			parameters: {
				url: 'https://slack.com/api/auth.test',
				authentication: 'predefinedCredentialType',
				nodeCredentialType: SLACK_CREDENTIAL_TYPE,
				options: {},
			},
			...slackCredentials(slackCredential),
		},
		slackDms: {
			id: NODE_IDS.slackDms,
			name: names.slackDms,
			type: SLACK_NODE_TYPE,
			typeVersion: SLACK_NODE_VERSION,
			position: [column(3, false), 0],
			...shared,
			parameters: search(slackDmsQuery(previousRun)),
			...slackCredentials(slackCredential),
		},
		slackMentions: {
			id: NODE_IDS.slackMentions,
			name: names.slackMentions,
			type: SLACK_NODE_TYPE,
			typeVersion: SLACK_NODE_VERSION,
			position: [column(4, false), 0],
			...shared,
			parameters: search(slackMentionsQuery(previousRun, names.slackAccount)),
			...slackCredentials(slackCredential),
		},
	};
}

/**
 * Sends the digest to the user in Slack, next to the email. The digest has the user's own direct
 * messages, so it goes only to them.
 */
function buildSlackNode(
	{ slackCredential, format }: DailyInboxDigestOptions,
	names: DigestNodeNames,
): WorkflowNode {
	const withAi = usesAi(format);

	return {
		id: NODE_IDS.slack,
		name: names.slack,
		type: SLACK_NODE_TYPE,
		typeVersion: SLACK_NODE_VERSION,
		position: [deliveryColumn(withAi, true), 200],
		parameters: {
			authentication: 'oAuth2',
			resource: 'message',
			operation: 'post',
			select: 'user',
			user: {
				__rl: true,
				mode: 'id',
				value: `={{ $(${JSON.stringify(names.slackAccount)}).first().json.user_id }}`,
			},
			text: deliveredText(withAi, names.build),
			otherOptions: {},
		},
		...slackCredentials(slackCredential),
	};
}

function buildSendNode(
	{ provider, recipientEmail, format }: DailyInboxDigestOptions,
	name: string,
	buildName: string,
	withSlack: boolean,
): WorkflowNode {
	const withAi = usesAi(format);
	const base = {
		id: NODE_IDS.send,
		name,
		position: [deliveryColumn(withAi, withSlack), 0] as [number, number],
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

/** The nodes of every step, each with the node that it is. */
function buildNodes(
	options: DailyInboxDigestOptions,
	names: DigestNodeNames,
	withSlack: boolean,
): Array<[DigestNode, WorkflowNode]> {
	const { format, hour, minute, weekdaysOnly, provider } = options;
	const slackRead = buildSlackReadNodes(options, names);

	return [
		[
			'trigger',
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
		],
		[
			'read',
			options.placeholderRead
				? buildPlaceholderReadNode(names.read)
				: withMailboxCredential(buildReadNode(provider, names.read), options),
		],
		...SLACK_READ_NODES.map((node): [DigestNode, WorkflowNode] => [node, slackRead[node]]),
		[
			'build',
			{
				id: NODE_IDS.build,
				name: names.build,
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [column(2, withSlack), 0],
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
								value: buildDigestExpression(options, names, withSlack),
							},
						],
					},
					options: {},
				},
			},
		],
		['ai', buildAiNode(format, names.ai, withSlack)],
		[
			'send',
			withMailboxCredential(buildSendNode(options, names.send, names.build, withSlack), options),
		],
		['slack', buildSlackNode(options, names)],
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
 * the user has answered so far, and adds the Slack step when the user integrates Slack: the digest
 * then reads the user's Slack direct messages and mentions, and goes to them in Slack too. A
 * connection needs both of its nodes.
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
	const withSlack = shown.has('slack');
	const isShown = (node: DigestNode) => shown.has(STEP_OF_NODE[node]);
	const connections: NonNullable<WorkflowDataCreate['connections']> = {};

	for (const [from, to] of digestConnections(withAi, withSlack)) {
		if (!isShown(from) || !isShown(to)) continue;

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
		nodes: buildNodes(options, names, withSlack)
			.filter(([node]) => isShown(node))
			.map(([, node]) => node),
		connections,
	};
}

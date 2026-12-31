import { DateTime } from 'luxon';
import {
	AI_CREDENTIAL_TYPE,
	AI_MODEL,
	AI_NODE_TYPE,
	buildDailyInboxDigestWorkflow,
	DEFAULT_DIGEST_OPTIONS,
	type DigestFormat,
	type DigestNodeNames,
	previousRunExpression,
	usesAi,
} from './dailyInboxDigest';

const NAMES: DigestNodeNames = {
	trigger: 'Every day at 8:00 AM',
	read: 'Get unread emails',
	build: 'List the unread emails',
	ai: 'Group by priority',
	send: 'Email me the digest',
	slackAccount: 'Get my Slack account',
	slackDms: 'Get my Slack DMs',
	slackMentions: 'Get my Slack mentions',
	slack: 'Send the digest to Slack',
};

// The plain bullet list has no AI step, so it is the baseline of the structure tests.
const build = (overrides: Partial<typeof DEFAULT_DIGEST_OPTIONS> = {}) =>
	buildDailyInboxDigestWorkflow(
		{
			...DEFAULT_DIGEST_OPTIONS,
			format: 'bullets',
			recipientEmail: 'me@example.com',
			...overrides,
		},
		NAMES,
	);

const nodeTypes = (workflow: ReturnType<typeof build>) =>
	workflow.nodes?.map((node) => node.type) ?? [];

describe('buildDailyInboxDigestWorkflow', () => {
	describe('with only the steps that the user has answered', () => {
		it('has no node before any step is shown', () => {
			const workflow = build({ shownSteps: [] });

			expect(workflow.nodes).toEqual([]);
			expect(workflow.connections).toEqual({});
		});

		it('shows the schedule trigger once the schedule is answered', () => {
			const workflow = build({ shownSteps: ['trigger'] });

			expect(workflow.nodes?.map((node) => node.name)).toEqual(['Every day at 8:00 AM']);
		});

		it('shows the mailbox node once the mailbox is answered', () => {
			const workflow = build({ shownSteps: ['trigger', 'read'] });

			expect(nodeTypes(workflow)).toEqual([
				'n8n-nodes-base.scheduleTrigger',
				'n8n-nodes-base.gmail',
			]);
			expect(workflow.connections).toEqual({
				'Every day at 8:00 AM': { main: [[{ node: 'Get unread emails', type: 'main', index: 0 }]] },
			});
		});

		it('shows a node that needs no account for the mailbox step, until the user picks a mailbox', () => {
			const workflow = build({ shownSteps: ['trigger', 'read'], placeholderRead: true });

			expect(nodeTypes(workflow)).toEqual([
				'n8n-nodes-base.scheduleTrigger',
				'n8n-nodes-base.code',
			]);
			expect(workflow.nodes?.[1].name).toBe('Get unread emails');
			expect(workflow.nodes?.[1].credentials).toBeUndefined();
		});

		it('keeps the order of the steps, whatever order they were answered in', () => {
			const workflow = build({ shownSteps: ['send', 'build', 'trigger'] });

			expect(workflow.nodes?.map((node) => node.name)).toEqual([
				'Every day at 8:00 AM',
				'List the unread emails',
				'Email me the digest',
			]);
		});

		it('connects only two steps that are both shown', () => {
			const workflow = build({ shownSteps: ['trigger', 'build', 'send'] });

			expect(workflow.connections).toEqual({
				'List the unread emails': {
					main: [[{ node: 'Email me the digest', type: 'main', index: 0 }]],
				},
			});
		});
	});

	it('chains the schedule, the mailbox, the digest and the delivery', () => {
		const workflow = build();

		expect(workflow.nodes?.map((node) => node.name)).toEqual([
			'Every day at 8:00 AM',
			'Get unread emails',
			'List the unread emails',
			'Email me the digest',
		]);
		expect(workflow.connections).toEqual({
			'Every day at 8:00 AM': { main: [[{ node: 'Get unread emails', type: 'main', index: 0 }]] },
			'Get unread emails': { main: [[{ node: 'List the unread emails', type: 'main', index: 0 }]] },
			'List the unread emails': {
				main: [[{ node: 'Email me the digest', type: 'main', index: 0 }]],
			},
		});
	});

	it('runs every day at the chosen time by default', () => {
		const trigger = build({ hour: 18, minute: 30 }).nodes?.[0];

		expect(trigger?.parameters).toEqual({
			rule: { interval: [{ field: 'days', triggerAtHour: 18, triggerAtMinute: 30 }] },
		});
	});

	it('runs Monday to Friday for weekdays only', () => {
		const trigger = build({ weekdaysOnly: true }).nodes?.[0];

		expect(trigger?.parameters).toEqual({
			rule: {
				interval: [
					{ field: 'weeks', triggerAtDay: [1, 2, 3, 4, 5], triggerAtHour: 8, triggerAtMinute: 0 },
				],
			},
		});
	});

	it.each([
		{
			provider: 'gmail' as const,
			types: [
				'n8n-nodes-base.scheduleTrigger',
				'n8n-nodes-base.gmail',
				'n8n-nodes-base.set',
				'n8n-nodes-base.gmail',
			],
		},
		{
			provider: 'outlook' as const,
			types: [
				'n8n-nodes-base.scheduleTrigger',
				'n8n-nodes-base.microsoftOutlook',
				'n8n-nodes-base.set',
				'n8n-nodes-base.microsoftOutlook',
			],
		},
	])('reads and sends the digest with $provider', ({ provider, types }) => {
		expect(nodeTypes(build({ provider }))).toEqual(types);
	});

	it('reads only the unread emails of the Gmail inbox', () => {
		const [, read] = build({ provider: 'gmail' }).nodes ?? [];

		expect(read?.parameters).toMatchObject({
			filters: { readStatus: 'unread', labelIds: ['INBOX'] },
		});
	});

	it('sends an email digest to the recipient', () => {
		const send = build().nodes?.at(-1);

		expect(send?.parameters).toMatchObject({ operation: 'send', sendTo: 'me@example.com' });
	});

	it('reads only the unread emails of the Outlook inbox, and sends the digest as plain text', () => {
		const [, read] = build({ provider: 'outlook' }).nodes ?? [];
		const send = build({ provider: 'outlook' }).nodes?.at(-1);

		expect(read?.parameters).toMatchObject({
			resource: 'folderMessage',
			operation: 'getAll',
			folderId: { mode: 'id', value: 'inbox' },
			filtersUI: { values: { filterBy: 'filters', filters: { readStatus: 'unread' } } },
		});
		expect(send?.parameters).toMatchObject({ additionalFields: { bodyContentType: 'Text' } });
	});

	describe('with an empty inbox', () => {
		it('lets the run go on, because the read step still passes one item', () => {
			const [, read] = build().nodes ?? [];
			const [, outlookRead] = build({ provider: 'outlook' }).nodes ?? [];

			expect(read?.alwaysOutputData).toBe(true);
			expect(outlookRead?.alwaysOutputData).toBe(true);
		});

		it('builds one digest for all the emails, from the read step', () => {
			const digest = build().nodes?.[2];
			const value = (
				digest?.parameters as { assignments: { assignments: Array<{ value: string }> } }
			).assignments.assignments[0].value;

			expect(digest?.executeOnce).toBe(true);
			expect(value).toContain('$("Get unread emails").all()');
			expect(value).toContain('No unread emails right now.');
		});

		it('reads the fields of the chosen provider', () => {
			const digest = build({ provider: 'outlook', format: 'briefing' }).nodes?.[2];
			const value = (
				digest?.parameters as { assignments: { assignments: Array<{ value: string }> } }
			).assignments.assignments[0].value;

			// The Outlook node simplifies `from` to the address of the sender.
			expect(value).toContain('item.json.from');
			expect(value).not.toContain('emailAddress');
			expect(value).toContain('item.json.bodyPreview');
		});
	});

	describe('the settings of the workflow', () => {
		it('runs the schedule in the time zone of the user', () => {
			expect(build().settings).toEqual({
				executionOrder: 'v1',
				timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
			});
		});
	});

	describe('with the Slack step', () => {
		const slackCredential = { id: 'cred-2', name: 'Slack account' };
		const mailboxCredential = { id: 'cred-1', name: 'Gmail account' };
		const withSlack = (overrides: Partial<typeof DEFAULT_DIGEST_OPTIONS> = {}) =>
			build({ shownSteps: ['trigger', 'read', 'build', 'send', 'slack'], ...overrides });
		const nodeNamed = (workflow: ReturnType<typeof build>, name: string) =>
			workflow.nodes?.find((node) => node.name === name);
		const digestValue = (workflow: ReturnType<typeof build>) =>
			(
				nodeNamed(workflow, NAMES.build)?.parameters as {
					assignments: { assignments: Array<{ value: string }> };
				}
			).assignments.assignments[0].value;

		it('has no Slack node until the user adds Slack', () => {
			expect(nodeTypes(build())).not.toContain('n8n-nodes-base.slack');
			expect(nodeTypes(build())).not.toContain('n8n-nodes-base.httpRequest');
		});

		it('reads Slack between the inbox and the digest, and sends the digest next to the email', () => {
			const workflow = withSlack();

			expect(workflow.nodes?.map((node) => node.name)).toEqual([
				NAMES.trigger,
				NAMES.read,
				NAMES.slackAccount,
				NAMES.slackDms,
				NAMES.slackMentions,
				NAMES.build,
				NAMES.send,
				NAMES.slack,
			]);
			const next = (name: string) =>
				workflow.connections?.[name]?.main[0]?.map((connection) => connection.node);
			expect(next(NAMES.read)).toEqual([NAMES.slackAccount]);
			expect(next(NAMES.slackAccount)).toEqual([NAMES.slackDms]);
			expect(next(NAMES.slackDms)).toEqual([NAMES.slackMentions]);
			expect(next(NAMES.slackMentions)).toEqual([NAMES.build]);
			expect(next(NAMES.build)).toEqual([NAMES.send, NAMES.slack]);
		});

		it('finds the Slack account of the user with the Slack credential', () => {
			const account = nodeNamed(withSlack({ slackCredential }), NAMES.slackAccount);

			expect(account?.type).toBe('n8n-nodes-base.httpRequest');
			expect(account?.parameters).toMatchObject({
				url: 'https://slack.com/api/auth.test',
				authentication: 'predefinedCredentialType',
				nodeCredentialType: 'slackOAuth2Api',
			});
			expect(account?.credentials).toEqual({ slackOAuth2Api: slackCredential });
		});

		it('searches the direct messages and the mentions of the user since yesterday', () => {
			const workflow = withSlack();
			const queryOf = (name: string) =>
				(nodeNamed(workflow, name)?.parameters as { query: string }).query;

			expect(nodeNamed(workflow, NAMES.slackDms)?.parameters).toMatchObject({
				authentication: 'oAuth2',
				resource: 'message',
				operation: 'search',
			});
			expect(queryOf(NAMES.slackDms)).toContain('to:me after:');
			expect(queryOf(NAMES.slackMentions)).toContain(
				`$("${NAMES.slackAccount}").first().json.user_id`,
			);
		});

		it('starts the search on the day of the previous run', () => {
			const workflow = withSlack({ hour: 8, minute: 30 });
			const query = (nodeNamed(workflow, NAMES.slackDms)?.parameters as { query: string }).query;

			expect(query).toContain(previousRunExpression({ hour: 8, minute: 30, weekdaysOnly: false }));
			expect(digestValue(workflow)).toContain('Number(item.json.ts) * 1000 >');
		});

		describe('previous run', () => {
			// The expression runs in the workflow, where `$today` is the start of the day.
			const previousRun = (weekdaysOnly: boolean, today: string) =>
				new Function(
					'$today',
					`return ${previousRunExpression({ hour: 8, minute: 30, weekdaysOnly })}`,
				)(DateTime.fromISO(today)).toISODate() as string;

			it('is yesterday for a daily digest', () => {
				expect(previousRun(false, '2027-01-04')).toBe('2027-01-03');
			});

			it('is Friday on a Monday for a weekday digest', () => {
				expect(previousRun(true, '2027-01-04')).toBe('2027-01-01');
				expect(previousRun(true, '2027-01-05')).toBe('2027-01-04');
			});
		});

		it('keeps the email digest when Slack fails', () => {
			const workflow = withSlack();

			for (const name of [NAMES.slackAccount, NAMES.slackDms, NAMES.slackMentions]) {
				expect(nodeNamed(workflow, name)).toMatchObject({
					executeOnce: true,
					alwaysOutputData: true,
					onError: 'continueRegularOutput',
				});
			}
		});

		it('adds the Slack messages to the digest, each one once', () => {
			const value = digestValue(withSlack());

			expect(value).toContain(`$("${NAMES.slackDms}").all()`);
			expect(value).toContain(`$("${NAMES.slackMentions}").all()`);
			expect(value).toContain('permalink');
			expect(value).toContain('Nothing new in your inbox or in Slack right now.');
			expect(digestValue(build())).not.toContain('Slack');
		});

		it('sends the digest only to the user, by the ID of their Slack account', () => {
			const slack = nodeNamed(withSlack(), NAMES.slack);

			expect(slack?.parameters).toMatchObject({
				resource: 'message',
				operation: 'post',
				select: 'user',
				user: {
					mode: 'id',
					value: `={{ $("${NAMES.slackAccount}").first().json.user_id }}`,
				},
			});
			expect(slack?.parameters).not.toHaveProperty('channelId');
		});

		it('gives the Slack nodes the Slack credential, and never the mailbox one', () => {
			const workflow = withSlack({ mailboxCredential, slackCredential });

			for (const name of [NAMES.slackDms, NAMES.slackMentions, NAMES.slack]) {
				expect(nodeNamed(workflow, name)?.credentials).toEqual({ slackOAuth2Api: slackCredential });
			}
			expect(nodeNamed(workflow, NAMES.send)?.credentials).toEqual({
				gmailOAuth2: mailboxCredential,
			});
		});

		it('sets no Slack credential before Slack is connected', () => {
			expect(nodeNamed(withSlack({ mailboxCredential }), NAMES.slack)?.credentials).toBeUndefined();
		});

		it('moves the digest and the delivery to the right, to make room for the Slack nodes', () => {
			const x = (workflow: ReturnType<typeof build>, name: string) =>
				nodeNamed(workflow, name)?.position?.[0];

			expect(x(withSlack(), NAMES.slackMentions)).toBe(960);
			expect(x(withSlack(), NAMES.build)).toBe(1200);
			expect(x(withSlack(), NAMES.send)).toBe(1440);
			expect(x(build(), NAMES.build)).toBe(480);
		});

		it('tells the AI step about the Slack messages', () => {
			const ai = nodeNamed(
				build({
					format: 'priority',
					shownSteps: ['trigger', 'read', 'build', 'ai', 'send', 'slack'],
				}),
				NAMES.ai,
			);

			expect(
				(ai?.parameters as { options: { systemMessage: string } }).options.systemMessage,
			).toContain('Slack messages');
		});
	});

	it('keeps the connections in step with renamed nodes', () => {
		const workflow = buildDailyInboxDigestWorkflow(DEFAULT_DIGEST_OPTIONS, {
			trigger: 'Weekdays at 6:00 PM',
			read: 'Read',
			build: 'Build',
			ai: 'Write',
			send: 'Send',
			slackAccount: 'Slack account',
			slackDms: 'Slack DMs',
			slackMentions: 'Slack mentions',
			slack: 'Slack',
		});

		expect(Object.keys(workflow.connections ?? {})).toEqual([
			'Weekdays at 6:00 PM',
			'Read',
			'Build',
			'Write',
		]);
	});

	it('sets the parameters that node subtitles show, because the canvas fills no defaults', () => {
		const [, read, digest] = build().nodes ?? [];

		expect(read?.parameters).toMatchObject({ resource: 'message', operation: 'getAll' });
		expect(digest?.parameters).toMatchObject({ mode: 'manual' });
	});

	describe('with a connected mailbox', () => {
		const mailboxCredential = { id: 'cred-1', name: 'Gmail account' };

		it('gives the nodes that use the mailbox its credential', () => {
			const [, read, , send] = build({ mailboxCredential }).nodes ?? [];

			expect(read?.credentials).toEqual({ gmailOAuth2: mailboxCredential });
			expect(send?.credentials).toEqual({ gmailOAuth2: mailboxCredential });
		});

		it('uses the credential type of the chosen provider', () => {
			const [, read] = build({ provider: 'outlook', mailboxCredential }).nodes ?? [];

			expect(read?.credentials).toEqual({ microsoftOutlookOAuth2Api: mailboxCredential });
		});

		it('sets no credential before the mailbox is connected', () => {
			const nodes = build().nodes ?? [];

			expect(nodes.every((node) => node.credentials === undefined)).toBe(true);
		});
	});

	it('gives every node a distinct id', () => {
		const ids = build().nodes?.map((node) => node.id) ?? [];

		expect(new Set(ids).size).toBe(ids.length);
	});

	describe('with an AI step', () => {
		const aiFormats: DigestFormat[] = ['priority', 'briefing', 'decide'];
		const withAi = (overrides: Partial<typeof DEFAULT_DIGEST_OPTIONS> = {}) =>
			build({ format: 'priority', ...overrides });
		const aiNode = (workflow: ReturnType<typeof build>) =>
			workflow.nodes?.find((node) => node.type === AI_NODE_TYPE);

		it.each(aiFormats)(
			'writes the %s format with an AI step between the digest and the delivery',
			(format) => {
				const workflow = withAi({ format });

				expect(nodeTypes(workflow)).toEqual([
					'n8n-nodes-base.scheduleTrigger',
					'n8n-nodes-base.gmail',
					'n8n-nodes-base.set',
					AI_NODE_TYPE,
					'n8n-nodes-base.gmail',
				]);
				expect(workflow.connections).toMatchObject({
					'List the unread emails': {
						main: [[{ node: 'Group by priority', type: 'main', index: 0 }]],
					},
					'Group by priority': {
						main: [[{ node: 'Email me the digest', type: 'main', index: 0 }]],
					},
				});
			},
		);

		it('has no AI step for the bullet list, even when the caller asks for one', () => {
			const workflow = build({ shownSteps: ['trigger', 'read', 'build', 'ai', 'send'] });

			expect(nodeTypes(workflow)).not.toContain(AI_NODE_TYPE);
			expect(workflow.connections).not.toHaveProperty('Group by priority');
		});

		it('uses Gateway credits, so the node holds no credential of the user', () => {
			const node = aiNode(withAi({ mailboxCredential: { id: 'cred-1', name: 'Gmail account' } }));

			expect(node?.credentials).toEqual({
				[AI_CREDENTIAL_TYPE]: { id: null, name: '', __aiGatewayManaged: true },
			});
		});

		it('asks the cheapest model, once for all the emails, and with no tools', () => {
			const node = aiNode(withAi());

			expect(node?.parameters).toMatchObject({
				resource: 'text',
				operation: 'message',
				modelId: { mode: 'id', value: AI_MODEL },
				builtInTools: {},
				options: { includeMergedResponse: true },
			});
			expect(AI_MODEL).toContain('flash-lite');
			expect(node?.executeOnce).toBe(true);
		});

		it('reads the digest that the previous step built', () => {
			const node = aiNode(withAi());

			expect(node?.parameters).toMatchObject({
				messages: { values: [{ content: '={{ $json.digest }}', role: 'user' }] },
			});
		});

		it('tells the model what each format is', () => {
			const instructions = (format: DigestFormat) =>
				String(
					(aiNode(withAi({ format }))?.parameters?.options as { systemMessage: string })
						.systemMessage,
				);

			expect(instructions('priority')).toContain('Needs a reply, Worth reading, Can wait');
			expect(instructions('briefing')).toContain('3 to 5 sentences');
			expect(instructions('decide')).toContain('Choose the form');
			for (const format of aiFormats) {
				expect(instructions(format)).toContain('No unread emails right now.');
			}
		});

		it('sends the plain list when the AI step fails, so the digest is never empty', () => {
			const workflow = withAi();
			const buildName = JSON.stringify(workflow.nodes?.[2]?.name);

			expect(aiNode(workflow)?.onError).toBe('continueRegularOutput');
			// An error item has no `digest`, and an empty answer has no text: both use the plain list.
			expect(workflow.nodes?.at(-1)?.parameters).toMatchObject({
				message: `={{ $json.mergedResponse || $(${buildName}).first().json.digest }}`,
			});
		});

		it('delivers the digest without the AI field for the bullet list', () => {
			expect(build().nodes?.at(-1)?.parameters).toMatchObject({ message: '={{ $json.digest }}' });
		});

		it('gives the AI step each email with its preview, and the bullet list none', () => {
			const valueOf = (workflow: ReturnType<typeof build>) =>
				(
					workflow.nodes?.[2]?.parameters as {
						assignments: { assignments: Array<{ value: string }> };
					}
				).assignments.assignments[0].value;

			expect(valueOf(withAi())).toContain('item.json.snippet');
			expect(valueOf(build())).not.toContain('item.json.snippet');
			expect(valueOf(build())).toContain('•');
		});

		it('moves the delivery one place to the right, to make room for the AI step', () => {
			const deliveryX = (workflow: ReturnType<typeof build>) =>
				workflow.nodes?.at(-1)?.position?.[0];

			expect(deliveryX(build())).toBe(720);
			expect(deliveryX(withAi())).toBe(960);
		});

		it('sends the email and the Slack node from the AI step', () => {
			const workflow = withAi({ shownSteps: ['trigger', 'read', 'build', 'ai', 'send', 'slack'] });

			expect(workflow.connections?.['Group by priority']).toEqual({
				main: [
					[
						{ node: 'Email me the digest', type: 'main', index: 0 },
						{ node: 'Send the digest to Slack', type: 'main', index: 0 },
					],
				],
			});
			expect(workflow.nodes?.at(-1)?.parameters).toMatchObject({
				text: `={{ $json.mergedResponse || $(${JSON.stringify(NAMES.build)}).first().json.digest }}`,
			});
		});

		it('says which formats an AI writes', () => {
			expect(aiFormats.every(usesAi)).toBe(true);
			expect(usesAi('bullets')).toBe(false);
		});
	});
});

import type { CaseContext, ConformanceCase } from '../../conformance/conformance';

const GENERAL = 'C01GENERAL1';
const json = { 'content-type': 'application/json' };
const form = { 'content-type': 'application/x-www-form-urlencoded' };
const api = (method: string) => `https://slack.com/api/${method}`;

/** The incoming webhook URL that the tenant shows in its Slack state. */
async function hookUrl({ tenant, memo }: CaseContext): Promise<string> {
	if (typeof memo.hookUrl !== 'string') {
		const state = await tenant.state?.('slack');
		const hooks = state?.incoming_webhooks;
		const first: unknown = Array.isArray(hooks) ? hooks[0] : undefined;
		memo.hookUrl =
			typeof first === 'object' && first !== null && 'url' in first ? String(first.url) : '';
	}
	return String(memo.hookUrl);
}

const post = (name: string, body: unknown): ConformanceCase => ({
	name,
	service: 'slack',
	method: 'POST',
	url: api('chat.postMessage'),
	headers: json,
	body,
});

const get = (name: string, url: string, mask?: RegExp[]): ConformanceCase => ({
	name,
	service: 'slack',
	method: 'GET',
	url,
	...(mask ? { mask } : {}),
});

const hook = (name: string, body: unknown, headers = json): ConformanceCase => ({
	name,
	service: 'slack',
	method: 'POST',
	url: hookUrl,
	noAuth: true,
	headers,
	body,
});

const create = (name: string, body: unknown, mask?: RegExp[]): ConformanceCase => ({
	name,
	service: 'slack',
	method: 'POST',
	url: api('conversations.create'),
	headers: json,
	body,
	...(mask ? { mask } : {}),
});

const timestampOf = (memo: Record<string, unknown>) => memo.ts;

/** The Slack Web API and incoming webhooks, as the n8n Slack node calls them. */
export const SLACK_CASES: ConformanceCase[] = [
	{ name: 'auth.test', service: 'slack', method: 'POST', url: api('auth.test') },
	{
		...post('chat.postMessage (JSON)', { channel: GENERAL, text: 'The release is out' }),
		keep: (body, memo) => {
			memo.ts = typeof body === 'object' && body !== null && 'ts' in body ? body.ts : undefined;
		},
	},
	{
		name: 'chat.postMessage (form)',
		service: 'slack',
		method: 'POST',
		url: api('chat.postMessage'),
		headers: form,
		body: `channel=${GENERAL}&text=From+a+form`,
	},
	post('chat.postMessage (blocks)', {
		channel: GENERAL,
		text: 'with blocks',
		blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*bold*' } }],
	}),
	post('chat.postMessage (channel by name)', { channel: '#general', text: 'by name' }),
	post('chat.postMessage (unknown channel)', { channel: 'C0NOPE', text: 'x' }),
	post('chat.postMessage (no text)', { channel: GENERAL }),
	get('conversations.history', `${api('conversations.history')}?channel=${GENERAL}`),
	get(
		'conversations.history (limit 1)',
		`${api('conversations.history')}?channel=${GENERAL}&limit=1`,
	),
	{
		name: 'chat.update',
		service: 'slack',
		method: 'POST',
		url: api('chat.update'),
		headers: json,
		bodyOf: (memo) => ({ channel: GENERAL, ts: timestampOf(memo), text: 'Edited' }),
	},
	{
		name: 'chat.delete',
		service: 'slack',
		method: 'POST',
		url: api('chat.delete'),
		headers: json,
		bodyOf: (memo) => ({ channel: GENERAL, ts: timestampOf(memo) }),
	},
	get('conversations.list', api('conversations.list')),
	get('users.info', `${api('users.info')}?user=U01GYMBOT01`),
	create('conversations.create', { name: 'launch' }, [/^body\.channel\.id$/]),
	{ name: 'unknown method', service: 'slack', method: 'POST', url: api('nothing.here') },
	{ name: 'no token', service: 'slack', method: 'POST', url: api('auth.test'), noAuth: true },
	{
		name: 'token of no tenant',
		service: 'slack',
		method: 'POST',
		url: api('auth.test'),
		noAuth: true,
		headers: { authorization: 'Bearer xoxb-made-up' },
	},
	get('conversations.list (limit 1)', `${api('conversations.list')}?limit=1`, [
		/^body\.channels\[0\]\.id$/,
	]),
	get('conversations.list (bad cursor)', `${api('conversations.list')}?cursor=nope`),
	get('users.info (unknown user)', `${api('users.info')}?user=UNOPE`),
	create('conversations.create (name taken)', { name: 'launch' }),
	create('conversations.create (bad name)', { name: 'Bad Name' }),
	create('conversations.create (private)', { name: 'secret', is_private: true }, [
		/^body\.channel\.id$/,
	]),
	get(
		'conversations.list (after create, private too)',
		`${api('conversations.list')}?types=public_channel,private_channel`,
		[/^body\.channels\[[01]\]\.id$/],
	),
	hook('incoming webhook', { text: 'hook' }),
	hook(
		'incoming webhook (form payload)',
		`payload=${encodeURIComponent(JSON.stringify({ text: 'form hook' }))}`,
		form,
	),
	hook('incoming webhook (blocks only)', {
		blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'b' } }],
	}),
	hook('incoming webhook (no text)', {}),
	hook('incoming webhook (bad JSON)', '{bad'),
	{
		name: 'incoming webhook (wrong secret)',
		service: 'slack',
		method: 'POST',
		url: 'https://hooks.slack.com/services/T01ACME0001/B01HOOK0001/x',
		noAuth: true,
		headers: json,
		body: { text: 'hook' },
	},
	get(
		'conversations.history (after webhooks)',
		`${api('conversations.history')}?channel=${GENERAL}&limit=3`,
	),
];

import {
	approvalDecisionOf,
	diffSettings,
	isApprovalCard,
	urlWithoutSecrets,
} from '../assistant-audit';

describe('approvalDecisionOf', () => {
	it.each([
		[{ approved: true }, { approved: true, scope: 'once' }],
		[
			{ approved: false, userInput: 'not now' },
			{ approved: false, scope: 'once' },
		],
		[
			{ approved: true, scope: 'session' },
			{ approved: true, scope: 'session' },
		],
		[
			{ approved: true, domainAccessAction: 'allow_once' },
			{ approved: true, scope: 'once', decision: 'allow_once' },
		],
		[
			{ approved: true, domainAccessAction: 'allow_domain' },
			{ approved: true, scope: 'session', decision: 'allow_domain' },
		],
		[
			{ approved: true, resourceDecision: 'allowForSession' },
			{ approved: true, scope: 'session', decision: 'allowForSession' },
		],
		[
			{ approved: true, resourceDecision: 'denyOnce' },
			{ approved: false, scope: 'once', decision: 'denyOnce' },
		],
		[
			{ approved: true, credentialDestination: { origin: 'https://api.example.com' } },
			{ approved: true, scope: 'session' },
		],
		[
			{ approved: false, credentialDestination: { origin: 'https://api.example.com' } },
			{ approved: false, scope: 'once' },
		],
	])('reads %j as %j', (answer, expected) => {
		expect(approvalDecisionOf(answer)).toEqual(expected);
	});

	it.each([
		['a question card', { approved: true, answers: [] }],
		['a credential card', { approved: true, credentials: { slackApi: 'cred-1' } }],
		['a workflow setup card', { approved: true, action: 'apply', nodeCredentials: {} }],
		['a credential auto setup', { approved: true, autoSetup: { credentialType: 'slackApi' } }],
		['a cancellation', { _type: 'agent.cancellation', message: 'Use Slack' }],
		['no answer', undefined],
	])('is null for %s', (_name, answer) => {
		expect(approvalDecisionOf(answer)).toBeNull();
	});

	it('is null for the answer to a card that is not an approval', () => {
		const card = { suspendPayload: { message: 'Name the table', inputType: 'text' } };

		expect(approvalDecisionOf({ approved: false }, card)).toBeNull();
	});

	it('reads the answer to an approval card', () => {
		const card = { suspendPayload: { message: 'Delete the workflow?', severity: 'destructive' } };

		expect(approvalDecisionOf({ approved: false }, card)).toEqual({
			approved: false,
			scope: 'once',
		});
	});
});

describe('isApprovalCard', () => {
	it.each([
		['a plain approval', { message: 'Run it?', severity: 'warning' }],
		['an approval with its input type', { message: 'Run it?', inputType: 'approval' }],
		['a domain-access card', { message: 'Fetch it?', domainAccess: { host: 'a.com' } }],
		['a resource-access card', { inputType: 'resource-decision', resourceDecision: {} }],
		['a credential-destination card', { credentialDestination: { origin: 'https://a.com' } }],
	])('is true for %s', (_name, payload) => {
		expect(isApprovalCard(payload)).toBe(true);
	});

	it.each([
		['a text card', { message: 'Name it', inputType: 'text' }],
		['a continue card', { message: 'Log in, then continue', inputType: 'continue' }],
		['a question card', { inputType: 'questions', questions: [] }],
		['an app blueprint card', { inputType: 'app-blueprint', appBlueprint: {} }],
		['a credential card', { credentialRequests: [] }],
		['a workflow setup card', { setupRequests: [] }],
		['an MCP connect card', { mcpConnectRequest: {} }],
		['a test listener card', { testListener: {} }],
		['no payload', undefined],
	])('is false for %s', (_name, payload) => {
		expect(isApprovalCard(payload)).toBe(false);
	});
});

describe('diffSettings', () => {
	it('gives the changed values, with a missing value as null', () => {
		expect(
			diffSettings(
				{ enabled: true, modelName: 'a', permissions: { runWorkflow: 'require_approval' } },
				{ enabled: true, sandboxProvider: 'daytona', permissions: { runWorkflow: 'always_allow' } },
			),
		).toEqual({
			modelName: { from: 'a', to: null },
			sandboxProvider: { from: null, to: 'daytona' },
			permissions: {
				from: { runWorkflow: 'require_approval' },
				to: { runWorkflow: 'always_allow' },
			},
		});
	});

	it('gives nothing for equal settings', () => {
		expect(diffSettings({ sites: ['a.com'] }, { sites: ['a.com'] })).toEqual({});
	});
});

describe('urlWithoutSecrets', () => {
	it.each([
		['https://user:pass@host.com/api?token=abc#x', 'https://host.com/api'],
		['https://host.com:8443/', 'https://host.com:8443/'],
		['not a url', 'not a url'],
		[null, null],
		[undefined, undefined],
	])('turns %j into %j', (url, expected) => {
		expect(urlWithoutSecrets(url)).toBe(expected);
	});
});

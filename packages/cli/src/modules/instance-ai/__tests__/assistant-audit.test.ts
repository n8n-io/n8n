import { approvalDecisionOf, diffSettings } from '../assistant-audit';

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

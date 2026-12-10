import { assertAgentAccessClearedFor, noAgentAccess } from '../agent-access-clearance';
import { mintAgentAccessClearance } from '../agent-access-mint';

describe('assertAgentAccessClearedFor', () => {
	const cleared = mintAgentAccessClearance({
		accountId: 'sa-1',
		resourceType: 'workflow',
		resourceIds: ['wf-1'],
		usageKey: 'tool:Refund',
	});

	it('accepts a clearance that binds to the account, the resource and the tool', () => {
		expect(() =>
			assertAgentAccessClearedFor(cleared, {
				accountId: 'sa-1',
				resourceType: 'workflow',
				resourceId: 'wf-1',
				usageKey: 'tool:Refund',
			}),
		).not.toThrow();
	});

	it('accepts a wildcard clearance for any resource of the type', () => {
		const any = mintAgentAccessClearance({
			accountId: 'sa-1',
			resourceType: 'workflow',
			resourceIds: ['*'],
			usageKey: 'tool:Refund',
		});

		expect(() =>
			assertAgentAccessClearedFor(any, {
				accountId: 'sa-1',
				resourceType: 'workflow',
				resourceId: 'wf-other',
				usageKey: 'tool:Refund',
			}),
		).not.toThrow();
	});

	it('accepts a clearance without a usage key for any tool', () => {
		const anyTool = mintAgentAccessClearance({
			accountId: 'sa-1',
			resourceType: 'credential',
			resourceIds: ['cred-1'],
		});

		expect(() =>
			assertAgentAccessClearedFor(anyTool, {
				accountId: 'sa-1',
				resourceType: 'credential',
				resourceId: 'cred-1',
				usageKey: 'tool:Anything',
			}),
		).not.toThrow();
	});

	it('accepts the no-account clearance only for a run that acts as no account', () => {
		const expected = { resourceType: 'workflow' as const, resourceId: 'wf-1' };

		expect(() =>
			assertAgentAccessClearedFor(noAgentAccess(), { ...expected, accountId: undefined }),
		).not.toThrow();
		expect(() =>
			assertAgentAccessClearedFor(noAgentAccess(), { ...expected, accountId: 'sa-1' }),
		).toThrow('is for account none, not sa-1');
	});

	it.each([
		{
			case: 'is missing',
			cleared: undefined,
			expected: { accountId: 'sa-1', resourceType: 'workflow' as const, resourceId: 'wf-1' },
			message: 'No agent access clearance for workflow wf-1',
		},
		{
			case: 'was not minted',
			cleared: {
				accountId: 'sa-1',
				resourceType: 'workflow',
				resourceIds: ['wf-1'],
				usageKey: 'tool:Refund',
			} as never,
			expected: { accountId: 'sa-1', resourceType: 'workflow' as const, resourceId: 'wf-1' },
			message: 'was not minted',
		},
		{
			case: 'is for another account',
			cleared,
			expected: { accountId: 'sa-2', resourceType: 'workflow' as const, resourceId: 'wf-1' },
			message: 'is for account sa-1, not sa-2',
		},
		{
			case: 'is for another resource type',
			cleared,
			expected: { accountId: 'sa-1', resourceType: 'credential' as const, resourceId: 'wf-1' },
			message: 'is for workflow, not credential',
		},
		{
			case: 'does not cover the resource',
			cleared,
			expected: { accountId: 'sa-1', resourceType: 'workflow' as const, resourceId: 'wf-2' },
			message: 'does not cover workflow wf-2',
		},
		{
			case: 'is for another tool',
			cleared,
			expected: {
				accountId: 'sa-1',
				resourceType: 'workflow' as const,
				resourceId: 'wf-1',
				usageKey: 'tool:Other',
			},
			message: 'is for "tool:Refund", not "tool:Other"',
		},
	])('rejects a clearance that $case', ({ cleared: given, expected, message }) => {
		expect(() => assertAgentAccessClearedFor(given, expected)).toThrow(message);
	});
});

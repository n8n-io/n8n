import type { SecurityCenterRuleSummary } from '@n8n/api-types';

import { securityCenterCsvFilename, toSecurityCenterCsv } from '../security-center-csv';

const summary = (overrides: Partial<SecurityCenterRuleSummary>): SecurityCenterRuleSummary => ({
	ruleId: 'git-node-risk',
	scope: 'workflow',
	title: 'Git node',
	description: 'Risky',
	severity: 'critical',
	state: 'actionRecommended',
	affectedWorkflowCount: 3,
	...overrides,
});

describe('toSecurityCenterCsv', () => {
	it('writes one row per rule with English labels and the scan date', () => {
		const csv = toSecurityCenterCsv({
			lastScannedAt: '2026-03-01T00:00:00.000Z',
			rules: [
				summary({}),
				summary({
					ruleId: 'instance-rule',
					scope: 'instance',
					title: 'Setting, with comma',
					severity: 'low',
					state: 'resolvedByOwner',
					affectedWorkflowCount: 0,
				}),
			],
		});

		expect(csv.split('\r\n')).toEqual([
			'scanned_at,rule_scope,rule_id,rule_title,severity,state,affected_workflows',
			'2026-03-01T00:00:00.000Z,workflow,git-node-risk,Git node,Critical,Action recommended,3',
			// An instance rule has no workflow count. A comma quotes the field.
			'2026-03-01T00:00:00.000Z,instance,instance-rule,"Setting, with comma",Low,Resolved by owner,',
			'',
		]);
	});

	it('writes the header only when no rule is listed', () => {
		expect(toSecurityCenterCsv({ rules: [] })).toBe(
			'scanned_at,rule_scope,rule_id,rule_title,severity,state,affected_workflows\r\n',
		);
	});
});

describe('securityCenterCsvFilename', () => {
	it('names the file by the day in UTC', () => {
		expect(securityCenterCsvFilename(new Date('2026-12-09T23:30:00.000Z'))).toBe(
			'security-center-2026-12-09.csv',
		);
	});
});

import type { AppShieldReport } from '@n8n/api-types';
import { Service } from '@n8n/di';

import { AppShieldBlockedError } from './app-shield-blocked.error';

// TEMPORARY: sample reports to preview the publish dialog before the providers exist.
// Set N8N_APPS_SHIELD_SAMPLE to `findings` or `failure`. Remove this before the PR.
const SAMPLE_REPORTS: Record<string, AppShieldReport> = {
	findings: {
		threshold: 'high',
		findings: [
			{
				provider: 'osv',
				blocking: true,
				severity: 'high',
				title: 'lodash 4.17.20 has a known advisory',
				description: 'Update lodash to 4.17.21 or later.',
				file: 'package-lock.json',
				line: 1042,
				ruleId: 'GHSA-35jh-r3h4-6jhm',
				url: 'https://osv.dev/vulnerability/GHSA-35jh-r3h4-6jhm',
			},
			{
				provider: 'webhook',
				blocking: true,
				severity: 'critical',
				title: 'API key in source',
				description: 'Move the key to a workflow credential and call the workflow from the app.',
				file: 'src/api.js',
				line: 3,
				ruleId: 'acme.secrets.api-key',
			},
			{
				provider: 'webhook',
				blocking: false,
				severity: 'medium',
				title: 'External script without integrity hash',
				description: 'Add an integrity attribute to the script tag.',
				file: 'index.html',
				line: 1,
			},
		],
		failures: [],
	},
	failure: {
		threshold: 'high',
		findings: [],
		failures: [{ provider: 'webhook', reason: 'No response after 30000 ms.' }],
	},
};

/** Runs the configured security checks on an app version before it is published. */
@Service()
export class AppShieldService {
	async assertVersionPasses(_projectId: string, _appId: string, _versionId: string) {
		const sample = SAMPLE_REPORTS[process.env.N8N_APPS_SHIELD_SAMPLE ?? ''];
		if (sample) throw new AppShieldBlockedError(sample);
	}
}

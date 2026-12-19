import type { IWorkflowSettings } from 'n8n-workflow';

import { makeReason } from './reason';
import type { EngineV2Reason } from './types';

/** Settings that engine v2 ignores or does not fully support yet. */
export function findSettingsReasons(settings: IWorkflowSettings): EngineV2Reason[] {
	const reasons: EngineV2Reason[] = [];

	if ((settings.redactionPolicy ?? 'none') !== 'none') {
		reasons.push(
			makeReason({
				code: 'REDACTION_POLICY',
				kind: 'temporary',
				severity: 'warning',
				problem:
					'Engine v2 is not fully tested with data redaction yet. Some execution data may not be redacted as expected.',
			}),
		);
	}

	if (settings.credentialResolverId) {
		reasons.push(
			makeReason({
				code: 'END_USER_CREDENTIALS',
				kind: 'temporary',
				problem: 'Engine v2 does not support end-user credentials yet.',
			}),
		);
	}

	return reasons;
}

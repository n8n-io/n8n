import type { AppShieldReport } from '@n8n/api-types';
import { UnprocessableRequestError } from '@n8n/errors';

/** The security checks of an app version found a blocking issue, or a check did not finish. */
export class AppShieldBlockedError extends UnprocessableRequestError {
	constructor(readonly report: AppShieldReport) {
		const message =
			report.failures.length > 0
				? 'A security check did not finish. Try again, or ask your admin to check the provider.'
				: 'Security checks found issues in this app version. Fix them before you publish.';
		super(message, undefined, { shield: report });
	}
}

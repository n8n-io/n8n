import type { AppShieldReport } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { truncate } from '@n8n/utils/string/truncate';

/** Keeps a long scanner report under the chat message limit. */
const MAX_ISSUES = 20;
const MAX_TEXT_LENGTH = 300;

/** The message that asks the Assistant to fix the issues that blocked an app publish. */
export function buildAppShieldFixPrompt(report: AppShieldReport): string {
	const i18n = useI18n();
	const issues = report.findings
		.filter(({ blocking }) => blocking)
		.slice(0, MAX_ISSUES)
		.map((finding) => {
			const severity = i18n.baseText(`apps.shield.severity.${finding.severity}`);
			const title = truncate(finding.title, MAX_TEXT_LENGTH);
			const description = truncate(finding.description, MAX_TEXT_LENGTH);
			if (!finding.file) {
				return i18n.baseText('instanceAi.appShieldFix.issue', {
					interpolate: { severity, title, description },
				});
			}
			const location = finding.line ? `${finding.file}:${finding.line}` : finding.file;
			return i18n.baseText('instanceAi.appShieldFix.issueAt', {
				interpolate: { severity, title, location, description },
			});
		})
		// A finding without a description leaves an empty second line.
		.map((issue) => issue.trimEnd())
		.join('\n');

	return i18n.baseText('instanceAi.appShieldFix.prompt', { interpolate: { issues } }).trim();
}

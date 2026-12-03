import type { AppShieldReportedFinding } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';

import { buildAppShieldFixPrompt } from '../appShieldFix';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string | number> }) => {
			if (!options?.interpolate) return key;
			return `${key}:${JSON.stringify(options.interpolate)}`;
		},
	}),
}));

function finding(overrides: Partial<AppShieldReportedFinding> = {}): AppShieldReportedFinding {
	return {
		provider: 'webhook',
		blocking: true,
		severity: 'high',
		title: 'Raw HTML.',
		description: 'Show it as text.',
		...overrides,
	};
}

describe('buildAppShieldFixPrompt', () => {
	it('lists the blocking findings with their location', () => {
		const prompt = buildAppShieldFixPrompt({
			threshold: 'high',
			findings: [
				finding({ file: 'src/NoteCard.vue', line: 18 }),
				finding({ title: 'No file.', file: undefined }),
				finding({ title: 'Below the threshold.', severity: 'low', blocking: false }),
			],
			failures: [],
		});

		expect(prompt).toContain('instanceAi.appShieldFix.prompt');
		expect(prompt).toContain('instanceAi.appShieldFix.issueAt');
		expect(prompt).toContain('src/NoteCard.vue:18');
		expect(prompt).toContain('No file.');
		expect(prompt).not.toContain('Below the threshold.');
	});

	it('shortens long scanner text', () => {
		const prompt = buildAppShieldFixPrompt({
			threshold: 'high',
			findings: [finding({ description: 'x'.repeat(5000) })],
			failures: [],
		});

		expect(prompt).not.toContain('x'.repeat(301));
	});
});

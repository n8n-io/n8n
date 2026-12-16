import { describe, expect, it } from 'vitest';

import { affectedPackages, dependencyAffectedPackages } from './affected-packages-analyzer.js';

const locale = 'packages/frontend/@n8n/i18n/src/locales/en.json';
const preview = 'packages/@n8n/mcp-apps/src/apps/workflow-preview/App.vue';
const loader = 'packages/@n8n/mcp-apps/src/server/resource-loader.ts';

describe('MCP Apps test selection in the workspace', () => {
	it('keeps the UI consumers but does not run CLI tests for a locale change', () => {
		const changedFiles = [locale];
		for (const selected of [
			affectedPackages({ changedFiles }),
			dependencyAffectedPackages({ changedFiles }),
		]) {
			expect(selected).toEqual(
				expect.arrayContaining([
					'@n8n/composables',
					'@n8n/design-system',
					'@n8n/mcp-apps',
					'n8n-editor-ui',
				]),
			);
			expect(selected).not.toContain('n8n');
		}
	});

	it.each([
		['composable', ['packages/frontend/@n8n/composables/src/useToast.ts']],
		[
			'design system and editor',
			[
				'packages/frontend/@n8n/design-system/src/components/N8nButton/Button.vue',
				'packages/frontend/editor-ui/src/app/App.vue',
			],
		],
		[
			'locale and promotions',
			[locale, 'packages/modules/promotions/frontend/src/components/PromotionGitHostSelect.vue'],
		],
	] as const)('keeps MCP Apps but skips CLI tests for a %s change', (_, files) => {
		const changedFiles = [...files];
		const affected = affectedPackages({ changedFiles });
		expect(affected).toContain('@n8n/mcp-apps');
		expect(affected).not.toContain('n8n');
		expect(dependencyAffectedPackages({ changedFiles })).not.toContain('n8n');
	});

	it.each([
		['direct app UI', [preview]],
		['server', [loader]],
		['UI and server', [locale, loader]],
		['app manifest', ['packages/@n8n/mcp-apps/src/apps-manifest.ts']],
		['shared telemetry', ['packages/@n8n/mcp-apps/src/telemetry-contract.ts']],
		['shared runtime dependency', ['packages/@n8n/utils/src/is-record.ts']],
		['design system dependencies', ['packages/frontend/@n8n/design-system/package.json']],
	] as const)('selects the full CLI suite for a %s change', (_, files) => {
		const changedFiles = [...files];
		expect(affectedPackages({ changedFiles })).toContain('n8n');
		expect(dependencyAffectedPackages({ changedFiles })).toContain('n8n');
	});
});

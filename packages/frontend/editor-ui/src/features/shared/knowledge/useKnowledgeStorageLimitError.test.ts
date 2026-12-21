import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	parseKnowledgeStorageLimitMeta,
	useKnowledgeStorageLimitError,
} from './useKnowledgeStorageLimitError';

const showError = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));
vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		locale: 'en',
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			options?.interpolate ? `${key} ${JSON.stringify(options.interpolate)}` : key,
	}),
}));

const MB = 1024 * 1024;
const limitBytes = 1536 * MB;

function refusal(meta: Record<string, unknown>) {
	return Object.assign(new Error('server message'), {
		meta: { limit: 'storage', limitBytes, ...meta },
	});
}

function shown() {
	const [error, title] = showError.mock.calls[0] as [Error, string];
	return { message: error.message, title };
}

describe('useKnowledgeStorageLimitError', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('falls back to the server message for an error without storage details', () => {
		const error = Object.assign(new Error('boom'), { meta: { refusal: {} } });

		useKnowledgeStorageLimitError().showStorageLimitError(error, 'Upload failed');

		expect(showError).toHaveBeenCalledWith(error, 'Upload failed');
	});

	it('shows the size of the collection limit for the collection scope', () => {
		useKnowledgeStorageLimitError().showStorageLimitError(
			refusal({ scope: 'collection' }),
			'Upload failed',
		);

		expect(shown()).toEqual({
			title: 'settings.context.collections.files.uploadTotalTooLarge.title',
			message: 'settings.context.collections.files.uploadTotalTooLarge.message {"size":"1.5 GB"}',
		});
	});

	it.each([
		{ subject: 'files' as const, key: 'agents.builder.storage.refusal.files' },
		{ subject: 'collection' as const, key: 'agents.builder.storage.refusal.collection' },
	])(
		'shows what is needed and what is left for the agent scope of $subject',
		({ subject, key }) => {
			useKnowledgeStorageLimitError().showStorageLimitError(
				refusal({ scope: 'agent', requiredBytes: 200 * MB, availableBytes: 100 * MB }),
				'Upload failed',
				{ subject },
			);

			expect(shown()).toEqual({
				title: 'agents.builder.storage.refusal.title',
				message: `${key} {"needed":"200 MB","left":"100 MB","limit":"1.5 GB"}`,
			});
		},
	);

	it('shows sizes below 1 MB in KB, not as 0 MB', () => {
		useKnowledgeStorageLimitError().showStorageLimitError(
			refusal({ scope: 'agent', requiredBytes: 500 * 1024, availableBytes: 125 }),
			'Upload failed',
			{ subject: 'files' },
		);

		expect(shown().message).toBe(
			'agents.builder.storage.refusal.files {"needed":"500 KB","left":"1 KB","limit":"1.5 GB"}',
		);
	});

	it('never shows the needed size as equal to the space left', () => {
		useKnowledgeStorageLimitError().showStorageLimitError(
			refusal({ scope: 'agent', requiredBytes: 1025, availableBytes: 1024 }),
			'Upload failed',
			{ subject: 'files' },
		);

		expect(shown().message).toBe(
			'agents.builder.storage.refusal.files {"needed":"2 KB","left":"1 KB","limit":"1.5 GB"}',
		);
	});

	it('names the agents for the agents scope', () => {
		const agents = ['A', 'B', 'C'].map((name) => ({
			id: name,
			name,
			projectId: 'p',
			usedBytes: 1,
		}));

		useKnowledgeStorageLimitError().showStorageLimitError(
			refusal({ scope: 'agents', agents }),
			'Upload failed',
		);

		expect(shown().message).toBe(
			'agents.builder.storage.refusal.agentsNamed {"count":"3","limit":"1.5 GB","names":"A, B, C"}',
		);
	});

	it('names three agents and counts the rest for four or more agents', () => {
		const agents = Array.from({ length: 4 }, (_, index) => ({
			id: String(index),
			name: `Agent ${index + 1}`,
			projectId: 'p',
			usedBytes: 1,
		}));

		useKnowledgeStorageLimitError().showStorageLimitError(
			refusal({ scope: 'agents', agents }),
			'Upload failed',
		);

		expect(shown().message).toBe(
			'agents.builder.storage.refusal.agentsNamed {"count":"4","limit":"1.5 GB","names":"agents.builder.storage.agentNamesMore {\\"names\\":\\"Agent 1, Agent 2, Agent 3\\",\\"count\\":\\"1\\"}"}',
		);
	});

	it('explains that publishing needs room for the agentOverLimit scope', () => {
		useKnowledgeStorageLimitError().showStorageLimitError(
			refusal({ scope: 'agentOverLimit', usedBytes: 2000 * MB }),
			'Publish failed',
		);

		expect(shown()).toEqual({
			title: 'agents.builder.storage.refusal.agentOverLimit.title',
			message: 'agents.builder.storage.refusal.agentOverLimit.message',
		});
	});

	it('parses the meta of a refusal and ignores other errors', () => {
		expect(parseKnowledgeStorageLimitMeta(refusal({ scope: 'collection' }))).toEqual({
			limit: 'storage',
			limitBytes,
			scope: 'collection',
		});
		expect(parseKnowledgeStorageLimitMeta(new Error('x'))).toBeUndefined();
		expect(parseKnowledgeStorageLimitMeta(undefined)).toBeUndefined();
	});
});

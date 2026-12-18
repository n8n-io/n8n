import { knowledgeStorageLimitMetaSchema, type KnowledgeStorageLimitMeta } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { formatMbOrGb, formatStorageSize } from '@n8n/utils/number/bytes';

/** The names of this many agents fit in a toast. */
const MAX_NAMED_AGENTS = 5;

/** The details of a storage limit refusal from the server, or `undefined` for any other error. */
export function parseKnowledgeStorageLimitMeta(
	error: unknown,
): KnowledgeStorageLimitMeta | undefined {
	const meta = (error as { meta?: unknown } | null | undefined)?.meta;
	const parsed = knowledgeStorageLimitMetaSchema.safeParse(meta);
	return parsed.success ? parsed.data : undefined;
}

/**
 * Shows the toast for a refusal because of a storage limit, with the sizes of the
 * server. `showStorageLimit` takes the details directly, for a check before the request.
 * Any other error shows the server message under the fallback title.
 */
export function useKnowledgeStorageLimitError() {
	const i18n = useI18n();
	const { showError } = useToast();

	/** `subject` is what the user tried to add to the agent. */
	function showStorageLimit(
		meta: KnowledgeStorageLimitMeta,
		options: { subject?: 'files' | 'collection' } = {},
	) {
		const limit = formatMbOrGb(meta.limitBytes);

		switch (meta.scope) {
			case 'collection':
				showError(
					new Error(
						i18n.baseText('settings.context.collections.files.uploadTotalTooLarge.message', {
							interpolate: { size: limit },
						}),
					),
					i18n.baseText('settings.context.collections.files.uploadTotalTooLarge.title'),
				);
				return;
			case 'agent':
				showError(
					new Error(
						i18n.baseText(
							options.subject === 'collection'
								? 'agents.builder.storage.refusal.collection'
								: 'agents.builder.storage.refusal.files',
							{
								interpolate: {
									needed: formatStorageSize(meta.requiredBytes),
									left: formatStorageSize(meta.availableBytes),
									limit,
								},
							},
						),
					),
					i18n.baseText('agents.builder.storage.refusal.title'),
				);
				return;
			case 'agents': {
				const count = meta.agents.length;
				const message =
					count > MAX_NAMED_AGENTS
						? i18n.baseText('agents.builder.storage.refusal.agentsCount', {
								interpolate: { count: String(count), limit },
							})
						: i18n.baseText('agents.builder.storage.refusal.agentsNamed', {
								interpolate: {
									count: String(count),
									limit,
									names: meta.agents.map(({ name }) => name).join(', '),
								},
								adjustToNumber: count,
							});
				showError(new Error(message), i18n.baseText('agents.builder.storage.refusal.title'));
				return;
			}
			case 'agentOverLimit':
				showError(
					new Error(i18n.baseText('agents.builder.storage.refusal.agentOverLimit.message')),
					i18n.baseText('agents.builder.storage.refusal.agentOverLimit.title'),
				);
		}
	}

	/** `subject` is what the user tried to add to the agent. */
	function showStorageLimitError(
		error: unknown,
		fallbackTitle: string,
		options: { subject?: 'files' | 'collection' } = {},
	) {
		const meta = parseKnowledgeStorageLimitMeta(error);
		if (meta) {
			showStorageLimit(meta, options);
		} else {
			showError(error, fallbackTitle);
		}
	}

	return { showStorageLimit, showStorageLimitError };
}

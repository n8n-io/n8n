import type {
	KnowledgeCollectionAgentUsageDto,
	KnowledgeCollectionFileDto,
	KnowledgeStorageLimitAgent,
} from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { formatMbOrGb, formatStorageSize } from '@n8n/utils/number/bytes';
import { computed, ref, type Ref } from 'vue';

import { getKnowledgeStorageState } from '@/features/shared/knowledge/knowledgeStorage';

/** The state of an agent's storage that its chip shows. Over the limit is an error; the others are warnings. */
export interface CollectionAgentStorageStatus {
	severity: 'error' | 'warning';
	reason: string;
}

/**
 * The storage of a collection and of the agents that use it, for the collection page. The agents
 * that an upload would put over their limit keep a warning until the next successful change.
 */
export function useCollectionStorage({
	files,
	limitBytes,
}: {
	files: Ref<KnowledgeCollectionFileDto[]>;
	limitBytes: Ref<number>;
}) {
	const i18n = useI18n();

	const agents = ref<KnowledgeCollectionAgentUsageDto[]>([]);
	/** The used bytes of each refused agent, from a check or a refusal of the server. */
	const refusedAgents = ref<Map<string, number>>(new Map());

	const collectionBytes = computed(() =>
		files.value.reduce((total, { fileSizeBytes }) => total + fileSizeBytes, 0),
	);
	// At or over the limit no file fits, so the collection or any of its agents blocks each upload.
	const agentsWithoutRoom = computed(() =>
		agents.value.filter(({ usedBytes }) => usedBytes >= limitBytes.value),
	);

	/** Why no upload fits, or `undefined` while there is room. */
	const noRoomReason = computed(() => {
		const limit = formatMbOrGb(limitBytes.value);
		if (collectionBytes.value >= limitBytes.value) {
			return i18n.baseText('settings.context.collections.files.collectionFull', {
				interpolate: { limit },
			});
		}
		const withoutRoom = agentsWithoutRoom.value;
		if (withoutRoom.length === 0) return undefined;
		return i18n.baseText('settings.context.collections.files.agentsWithoutRoom', {
			adjustToNumber: withoutRoom.length,
			interpolate: { limit, names: withoutRoom.map(({ name }) => name).join(', ') },
		});
	});

	function agentStorageStatus(
		agent: KnowledgeCollectionAgentUsageDto,
	): CollectionAgentStorageStatus | undefined {
		const limit = formatMbOrGb(limitBytes.value);
		const state = getKnowledgeStorageState(agent.usedBytes, limitBytes.value);
		if (state === 'over') {
			return {
				severity: 'error',
				reason: i18n.baseText('settings.context.collections.usedBy.agentOverLimit', {
					interpolate: { used: formatStorageSize(agent.usedBytes), limit },
				}),
			};
		}
		const refusedUsedBytes = refusedAgents.value.get(agent.id);
		if (refusedUsedBytes !== undefined) {
			return {
				severity: 'warning',
				reason: i18n.baseText('settings.context.collections.usedBy.agentWouldBeOver', {
					interpolate: { used: formatStorageSize(refusedUsedBytes), limit },
				}),
			};
		}
		if (state === 'near') {
			return {
				severity: 'warning',
				reason: i18n.baseText('settings.context.collections.usedBy.agentNearLimit', {
					interpolate: { used: formatStorageSize(agent.usedBytes), limit },
				}),
			};
		}
		return undefined;
	}

	const agentStorageStatuses = computed(
		() => new Map(agents.value.map((agent) => [agent.id, agentStorageStatus(agent)])),
	);

	function agentChipStorageProps(agentId: string) {
		const status = agentStorageStatuses.value.get(agentId);
		const reasons = status ? [status.reason] : [];
		return {
			invalid: status?.severity === 'error',
			invalidReasons: reasons,
			warning: status?.severity === 'warning',
			warningReasons: reasons,
		};
	}

	/** The agents that the added bytes put over their limit. */
	function agentsOverWith(addedBytes: number): KnowledgeStorageLimitAgent[] {
		return agents.value.filter(({ usedBytes }) => usedBytes + addedBytes > limitBytes.value);
	}

	function markRefused(refused: KnowledgeStorageLimitAgent[]) {
		refusedAgents.value = new Map(refused.map(({ id, usedBytes }) => [id, usedBytes]));
	}

	function clearRefused() {
		refusedAgents.value = new Map();
	}

	return {
		agents,
		collectionBytes,
		noRoomReason,
		agentChipStorageProps,
		agentsOverWith,
		markRefused,
		clearRefused,
	};
}

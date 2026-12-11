import {
	MAX_INSTANCE_AI_ATTACHMENTS_PER_MESSAGE,
	type InstanceAiResourceAttachment,
} from '@n8n/api-types';
import { toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue';

import {
	EMPTY_ASSISTANT_MENTION_COUNTS,
	type AssistantMentionCounts,
	type AssistantMentionItem,
	type AssistantMentionSelection,
	type AssistantWorkflowMentionItem,
} from '../assistantAtMentions.types';
import { mergeNodeSets } from '@/features/ai/instanceAi/utils/buildNodesAttachment';

type NodesAttachment = Extract<InstanceAiResourceAttachment, { type: 'nodes' }>;

function isGatewayAction(
	attachment: InstanceAiResourceAttachment,
	action: { nodeType: string; resource?: string; operation: string },
): boolean {
	return (
		attachment.type === 'gatewayAction' &&
		attachment.nodeType === action.nodeType &&
		attachment.resource === action.resource &&
		attachment.operation === action.operation
	);
}

interface SelectedMentionRecord {
	item: AssistantMentionItem;
	recordId: string;
}

export type AssistantMentionAttachmentSelectionResult =
	| { status: 'added'; truncated: boolean }
	| { status: 'duplicate'; truncated: false }
	| { status: 'limit'; truncated: false };

export type AssistantMentionAttachmentSubmissionSnapshot = readonly string[];

/**
 * Stages the mentions the user picks as resource attachments of the composer.
 * A mention stays a composer draft until the message is sent.
 */
export function useAssistantMentionAttachments(options: {
	files: Ref<File[]>;
	resources: Ref<InstanceAiResourceAttachment[]>;
	projectId: MaybeRefOrGetter<string | undefined>;
	reservedAttachmentCount: MaybeRefOrGetter<number>;
	onMentionRemoved?: (kind: AssistantMentionItem['kind']) => void;
	onCleared?: () => void;
}) {
	let recordSequence = 0;
	/** The staged mentions, keyed by mention key. */
	const selectedRecords = new Map<string, SelectedMentionRecord>();
	/** The same records by id, so a submission snapshot resolves to the records it captured. */
	const recordsById = new Map<string, SelectedMentionRecord>();

	function addRecord(item: AssistantMentionItem): void {
		const record = { item, recordId: `${item.key}:${++recordSequence}` };
		selectedRecords.set(item.key, record);
		recordsById.set(record.recordId, record);
	}

	function dropRecord(record: SelectedMentionRecord): void {
		if (selectedRecords.get(record.item.key) === record) selectedRecords.delete(record.item.key);
		recordsById.delete(record.recordId);
	}

	function setMatchesMention(
		set: NodesAttachment['sets'][number],
		item: AssistantWorkflowMentionItem,
	) {
		if (item.kind === 'node') {
			return set.nodes.length === 1 && set.nodes[0]?.id === item.entityId;
		}
		return item.kind === 'group' && set.canvasGroupId === item.entityId;
	}

	function attachmentContainsMention(item: AssistantMentionItem): boolean {
		if (item.kind === 'gatewayAction') {
			return options.resources.value.some((attachment) => isGatewayAction(attachment, item));
		}
		if (item.kind === 'agent') {
			return options.resources.value.some(
				(attachment) => attachment.type === 'agent' && attachment.id === item.entityId,
			);
		}
		if (item.kind === 'workflow') {
			return options.resources.value.some(
				(attachment) => attachment.type === 'workflow' && attachment.id === item.workflowId,
			);
		}

		return options.resources.value.some(
			(attachment) =>
				attachment.type === 'nodes' &&
				attachment.workflowId === item.workflowId &&
				attachment.sets.some((set) => setMatchesMention(set, item)),
		);
	}

	function reconcileSelectedRecords(): void {
		for (const record of [...selectedRecords.values()]) {
			if (attachmentContainsMention(record.item)) continue;
			dropRecord(record);
			options.onMentionRemoved?.(record.item.kind);
		}
	}

	function attachmentAddsResource(attachment: InstanceAiResourceAttachment): boolean {
		if (attachment.type === 'workflow') {
			return !options.resources.value.some(
				(current) => current.type === 'workflow' && current.id === attachment.id,
			);
		}
		if (attachment.type === 'nodes') {
			return !options.resources.value.some(
				(current) => current.type === 'nodes' && current.workflowId === attachment.workflowId,
			);
		}
		if (attachment.type === 'agent') {
			return !options.resources.value.some(
				(current) => current.type === 'agent' && current.id === attachment.id,
			);
		}
		if (attachment.type === 'gatewayAction') {
			return !options.resources.value.some((current) => isGatewayAction(current, attachment));
		}
		return true;
	}

	function addAttachment(attachment: InstanceAiResourceAttachment): void {
		if (
			attachment.type === 'workflow' ||
			attachment.type === 'agent' ||
			attachment.type === 'gatewayAction'
		) {
			if (!attachmentAddsResource(attachment)) return;
			options.resources.value = [...options.resources.value, attachment];
			return;
		}

		if (attachment.type === 'nodes') {
			const index = options.resources.value.findIndex(
				(current) => current.type === 'nodes' && current.workflowId === attachment.workflowId,
			);
			if (index !== -1) {
				const current = options.resources.value[index];
				if (current.type !== 'nodes') return;
				options.resources.value[index] = {
					...current,
					workflowName: attachment.workflowName ?? current.workflowName,
					sets: mergeNodeSets(current.sets, attachment.sets),
				};
				return;
			}
		}

		options.resources.value = [...options.resources.value, attachment];
	}

	function select(selection: AssistantMentionSelection): AssistantMentionAttachmentSelectionResult {
		if (selectedRecords.has(selection.item.key)) {
			return { status: 'duplicate', truncated: false };
		}

		if (
			attachmentAddsResource(selection.attachment) &&
			options.files.value.length +
				options.resources.value.length +
				toValue(options.reservedAttachmentCount) >=
				MAX_INSTANCE_AI_ATTACHMENTS_PER_MESSAGE
		) {
			return { status: 'limit', truncated: false };
		}

		addAttachment(selection.attachment);
		if (!attachmentContainsMention(selection.item)) {
			return { status: 'limit', truncated: false };
		}

		addRecord(selection.item);
		return { status: 'added', truncated: selection.truncated };
	}

	function updateResource(index: number, attachment: NodesAttachment): void {
		options.resources.value[index] = attachment;
		reconcileSelectedRecords();
	}

	function removeResource(index: number): void {
		options.resources.value = options.resources.value.filter((_, itemIndex) => itemIndex !== index);
		reconcileSelectedRecords();
	}

	function clearForProjectChange(): void {
		const records = [...selectedRecords.values()];
		if (records.length === 0) return;

		const nextResources: InstanceAiResourceAttachment[] = [];
		for (const attachment of options.resources.value) {
			if (attachment.type === 'agent') {
				if (!records.some(({ item }) => item.kind === 'agent' && item.entityId === attachment.id)) {
					nextResources.push(attachment);
				}
				continue;
			}
			if (attachment.type === 'workflow') {
				if (
					!records.some(({ item }) => item.kind === 'workflow' && item.workflowId === attachment.id)
				) {
					nextResources.push(attachment);
				}
				continue;
			}
			if (attachment.type !== 'nodes') {
				nextResources.push(attachment);
				continue;
			}

			const matchingItems = records.flatMap(({ item }) =>
				(item.kind === 'node' || item.kind === 'group') && item.workflowId === attachment.workflowId
					? [item]
					: [],
			);
			const sets = attachment.sets.filter(
				(set) => !matchingItems.some((item) => setMatchesMention(set, item)),
			);
			if (sets.length > 0) nextResources.push({ ...attachment, sets });
		}
		options.resources.value = nextResources;

		for (const record of records) dropRecord(record);
		options.onCleared?.();
	}

	function snapshotSubmission(): AssistantMentionAttachmentSubmissionSnapshot {
		return [...selectedRecords.values()].map(({ recordId }) => recordId);
	}

	function snapshotCounts(): AssistantMentionCounts {
		const counts: AssistantMentionCounts = { ...EMPTY_ASSISTANT_MENTION_COUNTS };
		for (const { item } of selectedRecords.values()) {
			counts[item.kind]++;
			counts.total++;
		}
		return counts;
	}

	function snapshotMentionedWorkflowIds(): string[] {
		return [
			...new Set(
				[...selectedRecords.values()].flatMap(({ item }) =>
					item.kind === 'agent' || item.kind === 'gatewayAction' ? [] : [item.workflowId],
				),
			),
		];
	}

	/**
	 * Take the mentions of a submission out of the draft, so the same mention
	 * can be picked again once the message is sent.
	 * @return A function that
	 * puts them back after a refused send, once the attachments are restored.
	 */
	function detachSubmission(
		recordIds: AssistantMentionAttachmentSubmissionSnapshot = snapshotSubmission(),
	): () => void {
		const records = recordIds
			.map((recordId) => recordsById.get(recordId))
			.filter((record) => record !== undefined);
		for (const record of records) dropRecord(record);

		let restored = false;
		return () => {
			if (restored) return;
			restored = true;
			for (const record of records) {
				// A newer pick of the same mention, made after the send, wins.
				if (selectedRecords.has(record.item.key)) continue;
				if (!attachmentContainsMention(record.item)) continue;
				selectedRecords.set(record.item.key, record);
				recordsById.set(record.recordId, record);
			}
		};
	}

	watch(
		() => toValue(options.projectId),
		(projectId, previousProjectId) => {
			if (previousProjectId !== undefined && projectId !== previousProjectId) {
				clearForProjectChange();
			}
		},
	);

	return {
		select,
		updateResource,
		removeResource,
		clearForProjectChange,
		snapshotSubmission,
		snapshotCounts,
		snapshotMentionedWorkflowIds,
		detachSubmission,
	};
}

<script setup lang="ts">
import { N8nAlertDialog } from '@n8n/design-system';
import { mcpServerUsageNotice } from '@n8n/frontend-module-mcp-servers';
import { useI18n } from '@n8n/i18n';
import { computed, onBeforeUnmount, ref, type VNode } from 'vue';

type ArchiveTarget = { id: string; name: string; active: boolean };

const locale = useI18n();

const pending = ref<{
	workflow: ArchiveTarget;
	usageNotice: VNode | null;
	resolve: (confirmed: boolean) => void;
} | null>(null);

const UsageNotice = () => pending.value?.usageNotice ?? null;
/** Each workflow card has this component, so the alert dialog mounts only on the first archive. */
const hasOpened = ref(false);

let isUnmounted = false;

const title = computed(() =>
	pending.value
		? locale.baseText('workflows.archive.confirm.title', {
				interpolate: { name: pending.value.workflow.name },
			})
		: '',
);

const description = computed(() =>
	locale.baseText(
		pending.value?.workflow.active
			? 'workflows.archive.confirm.descriptionPublished'
			: 'workflows.archive.confirm.description',
	),
);

/**
 * Asks before the archive of a workflow. The archive unpublishes a published workflow, and it
 * takes the workflow out of the custom MCP servers that use it, so AI clients lose the tool. So
 * the dialog opens for a published workflow and for a workflow that a server uses, and it lists
 * those servers. Returns `true` when the archive can start, and `false` on cancel or when the
 * dialog unmounts.
 */
async function confirm(workflow: ArchiveTarget): Promise<boolean> {
	const usageNotice = await mcpServerUsageNotice('workflow', workflow.id);
	if (isUnmounted) return false;
	if (!workflow.active && !usageNotice) return true;
	return await new Promise((resolve) => {
		hasOpened.value = true;
		pending.value = { workflow, usageNotice, resolve };
	});
}

function close(confirmed: boolean) {
	pending.value?.resolve(confirmed);
	pending.value = null;
}

onBeforeUnmount(() => {
	isUnmounted = true;
	close(false);
});

defineExpose({ confirm });
</script>

<template>
	<N8nAlertDialog
		v-if="hasOpened"
		:open="pending !== null"
		:title="title"
		:description="description"
		:action-label="locale.baseText('menuActions.archive')"
		:cancel-label="locale.baseText('generic.cancel')"
		size="medium"
		data-test-id="workflow-archive-dialog"
		@action="close(true)"
		@update:open="(open: boolean) => !open && close(false)"
	>
		<template v-if="pending?.usageNotice" #default>
			<UsageNotice />
		</template>
	</N8nAlertDialog>
</template>

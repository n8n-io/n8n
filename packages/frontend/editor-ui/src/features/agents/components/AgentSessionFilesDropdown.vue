<script setup lang="ts">
import type { AgentSessionFile } from '@n8n/api-types';
import {
	N8nDropdownMenu,
	N8nIconButton,
	N8nTooltip,
	TOOLTIP_DELAY_MS,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';

import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { sessionFileBaseName, sessionFileIcon } from '@/features/agents/utils/sessionFile';

const props = withDefaults(
	defineProps<{
		files: AgentSessionFile[];
		fileHref: (fileId: string) => string;
		size?: 'small' | 'medium';
	}>(),
	{ size: 'small' },
);

const i18n = useI18n();
const open = ref(false);
const label = computed(() => i18n.baseText('instanceAi.artifactsPanel.files'));

function fileCreatedAtLabel(createdAt: string) {
	const { date, time } = convertToDisplayDate(createdAt);
	return i18n.baseText('instanceAi.artifactsPanel.fileCreatedAt', {
		interpolate: { date: `${date} ${time}` },
	});
}

const items = computed<DropdownMenuItemProps[]>(() =>
	props.files.map((file) => ({
		id: file.fileId,
		testId: 'session-file-item',
		label: file.fileName,
		icon: { type: 'icon', value: sessionFileIcon(file) },
		hoverTooltip: fileCreatedAtLabel(file.createdAt),
	})),
);

/** Uses a temporary link, so the browser saves the file with its base name. **/
function downloadFile(fileId: string) {
	const file = props.files.find((entry) => entry.fileId === fileId);
	if (!file) return;
	const link = document.createElement('a');
	link.href = props.fileHref(fileId);
	link.download = sessionFileBaseName(file.fileName);
	link.click();
}
</script>

<template>
	<N8nTooltip :content="label" placement="bottom" :show-after="TOOLTIP_DELAY_MS" :disabled="open">
		<N8nDropdownMenu
			v-model="open"
			:items="items"
			placement="bottom-end"
			max-height="320px"
			width="320px"
			content-test-id="session-files-dropdown"
			@select="downloadFile"
		>
			<template #trigger>
				<N8nIconButton
					variant="ghost"
					:size="size"
					icon="list"
					icon-size="large"
					:aria-label="label"
					data-test-id="agent-session-files-toggle"
				/>
			</template>
		</N8nDropdownMenu>
	</N8nTooltip>
</template>

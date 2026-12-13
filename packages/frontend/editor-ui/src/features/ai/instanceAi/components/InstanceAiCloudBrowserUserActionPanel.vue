<script lang="ts" setup>
/**
 * The bar above the composer while a cloud browser task waits for the user: one row per task,
 * whose button opens the browser tab. A row goes away once the task stops waiting.
 */
import { N8nButton, N8nIcon, N8nSetupPanel, type SetupPanelItem } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, inject } from 'vue';

import { CloudBrowserLiveViewsKey } from '../composables/useCloudBrowserLiveViews';
import { CloudBrowserTasksKey } from '../composables/useCloudBrowserTasks';

const i18n = useI18n();
// The Instance AI view and the Assistant view both provide their tasks.
const tasks = inject(CloudBrowserTasksKey, undefined);
const liveViews = inject(CloudBrowserLiveViewsKey, undefined);
const openCloudBrowserTab = inject<((taskId: string) => void) | undefined>(
	'openCloudBrowserTab',
	undefined,
);

const items = computed<SetupPanelItem[]>(() =>
	(tasks?.value ?? []).flatMap((task) =>
		task.userAction
			? [
					{
						id: task.taskId,
						// The agent's request tells the user what to do. The task title is in the Browsers card.
						title:
							task.userAction.reason ||
							(task.title
								? i18n.baseText('instanceAi.cloudBrowser.userActionRowTitle', {
										interpolate: { title: task.title },
									})
								: i18n.baseText('instanceAi.cloudBrowser.tabName')),
						completed: false,
						hasAction: true,
					},
				]
			: [],
	),
);

/**
 * The user has control of the browser already: the request came with control, or the live view
 * says so after the user took over.
 */
function hasControl(taskId: string): boolean {
	const task = tasks?.value.find((candidate) => candidate.taskId === taskId);
	if (task?.userAction?.userHasControl) return true;
	const view = liveViews?.get(taskId);
	return view?.status === 'live' && view.userHasTakenOver === true;
}
</script>

<template>
	<N8nSetupPanel :items="items" data-test-id="instance-ai-cloud-browser-user-action-panel">
		<template #icon>
			<N8nIcon icon="globe" size="large" />
		</template>
		<template #action="{ item }">
			<N8nButton
				size="small"
				variant="outline"
				data-test-id="instance-ai-cloud-browser-take-over"
				@click="openCloudBrowserTab?.(item.id)"
			>
				{{
					i18n.baseText(
						hasControl(item.id)
							? 'instanceAi.cloudBrowser.openBrowser'
							: 'instanceAi.cloudBrowser.takeOver',
					)
				}}
			</N8nButton>
		</template>
	</N8nSetupPanel>
</template>

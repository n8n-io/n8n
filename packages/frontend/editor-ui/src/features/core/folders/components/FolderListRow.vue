<script setup lang="ts">
import { N8nHeading, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import TimeAgo from '@/app/components/TimeAgo.vue';
import ResourceListRow from '@/app/components/layouts/ResourceListRow.vue';
import { formatResourceListDate } from '@/app/components/layouts/resourceListColumns';

/** The folder row of a resource list. Workflow and Agent folders use it. */
const props = defineProps<{
	name: string;
	/** The label for the direct resources, for example "2 Agents". Hidden when empty. */
	resourceCountLabel?: string;
	subFolderCount: number;
	updatedAt: string | number | Date;
	createdAt: string | number | Date;
	/** The start of each cell's test id, for example `folder-card` */
	testIdPrefix: string;
}>();

defineSlots<{
	/** Content after the name, for example a read-only badge */
	badges?(): unknown;
	/** Content after the counts, for example the folder path in search results */
	details?(): unknown;
	/** The location column */
	location?(): unknown;
	/** The actions menu */
	actions?(): unknown;
}>();

const i18n = useI18n();
</script>

<template>
	<ResourceListRow>
		<template #name>
			<N8nIcon
				:data-test-id="`${props.testIdPrefix}-icon`"
				size="large"
				:class="$style.folderIcon"
				icon="folder"
			/>
			<N8nHeading
				tag="h2"
				bold
				size="small"
				:class="$style.name"
				:data-test-id="`${props.testIdPrefix}-name`"
			>
				{{ name }}
			</N8nHeading>
			<slot name="badges" />
			<span :class="$style.counts">
				<N8nText
					v-if="resourceCountLabel"
					size="small"
					color="text-light"
					:class="$style.infoCell"
					:data-test-id="`${props.testIdPrefix}-resource-count`"
				>
					{{ resourceCountLabel }}
				</N8nText>
				<N8nText
					v-if="subFolderCount > 0"
					size="small"
					color="text-light"
					:class="$style.infoCell"
					:data-test-id="`${props.testIdPrefix}-folder-count`"
				>
					{{ i18n.baseText('generic.folderCount', { interpolate: { count: subFolderCount } }) }}
				</N8nText>
			</span>
			<slot name="details" />
		</template>
		<template v-if="$slots.location" #location>
			<!-- Controls in a cell must not open the folder. -->
			<span :class="$style.cellContent" @click.stop.prevent>
				<slot name="location" />
			</span>
		</template>
		<template #updated>
			<N8nText
				size="medium"
				color="text-light"
				:class="$style.meta"
				:data-test-id="`${props.testIdPrefix}-last-updated`"
			>
				<TimeAgo :date="String(updatedAt)" />
			</N8nText>
		</template>
		<template #created>
			<N8nText
				size="medium"
				color="text-light"
				:class="$style.meta"
				:data-test-id="`${props.testIdPrefix}-created`"
			>
				{{ formatResourceListDate(createdAt) }}
			</N8nText>
		</template>
		<template v-if="$slots.actions" #actions>
			<span :class="$style.cellContent" @click.stop.prevent @keydown.stop>
				<span data-row-menu>
					<slot name="actions" />
				</span>
			</span>
		</template>
	</ResourceListRow>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

.folderIcon {
	flex-shrink: 0;
	color: var(--icon-color);
}

.name {
	min-width: 0;
	@include utils.utils-ellipsis;
}

.counts {
	display: inline-flex;
	flex-shrink: 0;
	white-space: nowrap;
}

.meta {
	@include utils.utils-ellipsis;
}

.infoCell {
	& + & {
		&::before {
			content: '·';
			margin: 0 var(--spacing--4xs);
		}
	}
}

.cellContent {
	display: contents;
}
</style>

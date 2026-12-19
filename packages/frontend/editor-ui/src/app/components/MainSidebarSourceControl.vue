<script lang="ts" setup>
import { computed, ref, useId } from 'vue';
import { useI18n } from '@n8n/i18n';
import { hasPermission } from '@/app/utils/rbac/permissions';
import { getResourcePermissions } from '@n8n/permissions';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { usePromotionsEnabled } from '@/features/shared/promotions/usePromotionsEnabled';
import { useRoute, useRouter } from 'vue-router';

import {
	N8nButton,
	N8nIcon,
	N8nIconButton,
	N8nText,
	N8nTooltip,
	N8nVisuallyHidden,
} from '@n8n/design-system';
defineProps<{
	isCollapsed: boolean;
}>();

const sourceControlStore = useSourceControlStore();
const projectStore = useProjectsStore();
const { isEnabled: isPromotionsEnabled } = usePromotionsEnabled();
const i18n = useI18n();
const route = useRoute();
const router = useRouter();
const tooltipOpenDelay = ref(600);
const pullReasonId = useId();
const pushReasonId = useId();

const currentBranch = computed(() => {
	return sourceControlStore.preferences.branchName;
});

// Check if the user has permission to push for at least one project
const hasPushPermission = computed(() => {
	return (
		hasPermission(['rbac'], { rbac: { scope: 'sourceControl:push' } }) ||
		projectStore.myProjects.some(
			(project) =>
				project.type === 'team' && getResourcePermissions(project?.scopes)?.sourceControl?.push,
		)
	);
});

const hasPullPermission = computed(() => {
	return hasPermission(['rbac'], { rbac: { scope: 'sourceControl:pull' } });
});

const isConnected = computed(
	() => sourceControlStore.preferences.connected && !!sourceControlStore.preferences.branchName,
);

const isPushDisabled = computed(
	() => sourceControlStore.preferences.branchReadOnly || !hasPushPermission.value,
);

const sourceControlAvailable = computed(
	() =>
		sourceControlStore.isEnterpriseSourceControlEnabled &&
		!isPromotionsEnabled.value &&
		(hasPullPermission.value || hasPushPermission.value),
);

function getAccessibleTextColor(backgroundColor: string): string {
	const hex = backgroundColor.replace('#', '');
	const r = parseInt(hex.slice(0, 2), 16) / 255;
	const g = parseInt(hex.slice(2, 4), 16) / 255;
	const b = parseInt(hex.slice(4, 6), 16) / 255;

	const getLuminance = (channel: number) => {
		return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
	};

	const luminance = 0.2126 * getLuminance(r) + 0.7152 * getLuminance(g) + 0.0722 * getLuminance(b);

	return luminance > 0.5 ? '#000000' : '#ffffff';
}

const accessibleTextColor = computed(() => {
	return getAccessibleTextColor(sourceControlStore.preferences.branchColor);
});

async function pushWorkfolder() {
	// Navigate to route with sourceControl param - modal will handle data loading and loading states
	void router.push({
		query: {
			...route.query,
			sourceControl: 'push',
		},
	});
}

function pullWorkfolder() {
	// Navigate to route with sourceControl param - modal will handle the pull operation
	void router.push({
		query: {
			...route.query,
			sourceControl: 'pull',
		},
	});
}
</script>

<template>
	<div
		v-if="sourceControlAvailable"
		:class="{
			[$style.sync]: true,
			[$style.collapsed]: isCollapsed,
			[$style.isConnected]: sourceControlStore.isEnterpriseSourceControlEnabled,
		}"
		data-test-id="main-sidebar-source-control"
	>
		<!-- One row like the nav rows: the branch icon with a dot in the branch color, the branch
		name, then Pull and Push as icon buttons. -->
		<div
			v-if="isConnected && !isCollapsed"
			:class="$style.row"
			data-test-id="main-sidebar-source-control-connected"
		>
			<span :class="$style.branchIcon">
				<N8nIcon icon="git-branch" size="large" />
				<span
					:class="$style.swatch"
					:style="{ background: sourceControlStore.preferences.branchColor }"
				/>
			</span>
			<span :class="$style.rowLabel" :title="currentBranch">{{ currentBranch }}</span>
			<N8nTooltip :show-after="tooltipOpenDelay" placement="top">
				<template #content>
					{{
						hasPullPermission
							? i18n.baseText('settings.sourceControl.button.pull')
							: i18n.baseText('settings.sourceControl.button.pull.forbidden')
					}}
				</template>
				<N8nIconButton
					variant="ghost"
					size="small"
					icon="arrow-down"
					:class="$style.rowAction"
					data-test-id="main-sidebar-source-control-pull"
					:disabled="!hasPullPermission"
					focusable-when-disabled
					:aria-describedby="!hasPullPermission ? pullReasonId : undefined"
					:aria-label="i18n.baseText('settings.sourceControl.button.pull')"
					@click="pullWorkfolder"
				/>
			</N8nTooltip>
			<N8nTooltip :show-after="tooltipOpenDelay" placement="top">
				<template #content>
					{{
						isPushDisabled
							? i18n.baseText('settings.sourceControl.button.push.forbidden')
							: i18n.baseText('settings.sourceControl.button.push')
					}}
				</template>
				<N8nIconButton
					variant="ghost"
					size="small"
					icon="arrow-up"
					:class="$style.rowAction"
					data-test-id="main-sidebar-source-control-push"
					:disabled="isPushDisabled"
					focusable-when-disabled
					:aria-describedby="isPushDisabled ? pushReasonId : undefined"
					:aria-label="i18n.baseText('settings.sourceControl.button.push')"
					@click="pushWorkfolder"
				/>
			</N8nTooltip>
			<N8nVisuallyHidden v-if="!hasPullPermission" :id="pullReasonId">{{
				i18n.baseText('settings.sourceControl.button.pull.forbidden')
			}}</N8nVisuallyHidden>
			<N8nVisuallyHidden v-if="isPushDisabled" :id="pushReasonId">{{
				i18n.baseText('settings.sourceControl.button.push.forbidden')
			}}</N8nVisuallyHidden>
		</div>
		<!-- Collapsed: the stacked layout of the legacy sidebar. -->
		<div
			v-else-if="isConnected"
			:class="$style.connected"
			data-test-id="main-sidebar-source-control-connected"
		>
			<N8nTooltip
				v-if="isCollapsed"
				:show-after="tooltipOpenDelay"
				placement="right"
				:avoid-collisions="false"
			>
				<template #content>
					<div>
						{{ currentBranch }}
					</div>
				</template>
				<div
					:class="$style.icon"
					:style="{
						color: accessibleTextColor,
						background: sourceControlStore.preferences.branchColor,
					}"
				>
					<N8nIcon icon="git-branch" size="small" />
				</div>
			</N8nTooltip>
			<div
				v-else
				:class="$style.icon"
				:style="{
					color: accessibleTextColor,
					background: sourceControlStore.preferences.branchColor,
				}"
			>
				<N8nIcon icon="git-branch" size="small" />
				<N8nText bold size="small" :class="$style.branchName">{{ currentBranch }}</N8nText>
			</div>
			<div :class="$style.buttonContainer">
				<N8nTooltip
					:disabled="!isCollapsed && hasPullPermission"
					as-child
					:show-after="tooltipOpenDelay"
					:placement="isCollapsed ? 'right' : 'top'"
				>
					<template #content>
						<div>
							{{
								!hasPullPermission
									? i18n.baseText('settings.sourceControl.button.pull.forbidden')
									: i18n.baseText('settings.sourceControl.button.pull')
							}}
						</div>
					</template>
					<N8nButton
						variant="ghost"
						size="xsmall"
						data-test-id="main-sidebar-source-control-pull"
						icon="arrow-down"
						:disabled="!hasPullPermission"
						focusable-when-disabled
						:aria-describedby="!hasPullPermission ? pullReasonId : undefined"
						:aria-label="i18n.baseText('settings.sourceControl.button.pull')"
						:label="isCollapsed ? '' : i18n.baseText('settings.sourceControl.button.pull')"
						@click="pullWorkfolder"
					/>
				</N8nTooltip>
				<N8nVisuallyHidden v-if="!hasPullPermission" :id="pullReasonId">{{
					i18n.baseText('settings.sourceControl.button.pull.forbidden')
				}}</N8nVisuallyHidden>
				<N8nTooltip
					:disabled="
						!isCollapsed && !sourceControlStore.preferences.branchReadOnly && hasPushPermission
					"
					as-child
					:show-after="tooltipOpenDelay"
					:placement="isCollapsed ? 'right' : 'top'"
				>
					<template #content>
						<div>
							{{
								sourceControlStore.preferences.branchReadOnly || !hasPushPermission
									? i18n.baseText('settings.sourceControl.button.push.forbidden')
									: i18n.baseText('settings.sourceControl.button.push')
							}}
						</div>
					</template>
					<N8nButton
						variant="ghost"
						size="xsmall"
						data-test-id="main-sidebar-source-control-push"
						icon="arrow-up"
						:label="isCollapsed ? '' : i18n.baseText('settings.sourceControl.button.push')"
						:disabled="sourceControlStore.preferences.branchReadOnly || !hasPushPermission"
						focusable-when-disabled
						:aria-describedby="
							sourceControlStore.preferences.branchReadOnly || !hasPushPermission
								? pushReasonId
								: undefined
						"
						:aria-label="i18n.baseText('settings.sourceControl.button.push')"
						@click="pushWorkfolder"
					/>
				</N8nTooltip>
				<N8nVisuallyHidden
					v-if="sourceControlStore.preferences.branchReadOnly || !hasPushPermission"
					:id="pushReasonId"
					>{{ i18n.baseText('settings.sourceControl.button.push.forbidden') }}</N8nVisuallyHidden
				>
			</div>
		</div>
	</div>
</template>

<style lang="scss" module>
.sync {
	display: flex;

	&.collapsed {
		padding: var(--spacing--2xs) 0 0;

		button {
			font-size: var(--font-size--2xs);
			border-radius: 0;
		}
	}
}

// Same box, padding, gap and text as the nav rows, so the icon and the label line up with them.
.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	width: 100%;
	min-width: 0;
	height: var(--spacing--xl);
	padding: var(--spacing--4xs);
	// The nav rows have a transparent border too.
	border: var(--border-width) solid transparent;
	color: var(--n8n-menu-item--label-color, var(--text-color));
}

.branchIcon {
	position: relative;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex: none;
	width: var(--spacing--lg);
	height: var(--spacing--lg);
	color: var(--n8n-menu-item--icon-color, var(--text-color--subtle));
}

// A dot in the branch color, the same as on the rail, so the row still tells branches apart.
.swatch {
	position: absolute;
	top: 0;
	right: 0;
	width: var(--spacing--3xs);
	height: var(--spacing--3xs);
	border-radius: var(--radius--full);
	box-shadow: 0 0 0 2px var(--app-shell--color--background);
}

.rowLabel {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-size: var(--font-size--sm);
	line-height: var(--font-size--lg);
}

.rowAction {
	flex: none;
	color: var(--text-color--subtler);

	&:hover,
	&:focus-visible {
		color: var(--text-color);
	}
}

.icon {
	padding: var(--spacing--4xs) var(--spacing--xs);
	display: flex;
	align-items: center;
	justify-content: center;
	gap: var(--spacing--3xs);
	width: 100%;
	height: 100%;
}

.buttonContainer {
	display: flex;
	align-items: center;
	justify-content: center;
}

.connected {
	display: flex;
	align-items: center;
	justify-content: center;
	border-top: var(--border);
	width: 100%;
}

.branchName {
	white-space: normal;
	line-break: anywhere;
	margin-top: -1px;
}

.collapsed {
	text-align: center;
	flex-direction: column-reverse;
	padding-top: var(--spacing--4xs);

	.connected {
		flex-direction: column-reverse;
		padding-right: 0;

		span[data-grace-area-trigger] {
			width: 100%;
		}

		button {
			width: 100% !important;
		}

		.icon {
			width: 100%;
			padding: var(--spacing--3xs) 0;
			justify-content: center;
		}
	}

	.buttonContainer {
		width: 100%;
		justify-content: stretch;
		align-items: center;
		flex-flow: column;
	}
}
</style>

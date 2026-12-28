<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from '@n8n/i18n';
import {
	N8nBadge,
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nInputLabel,
	N8nSelect2,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import type { SelectGroupItem, SelectValue } from '@n8n/design-system';

const props = defineProps<{
	nodeName: string;
	currentVersion: number;
	latest: number | undefined;
	/** Sorted, highest first. */
	versions: number[];
	/** The listed versions that are deprecated. */
	deprecated: number[];
	disabled: boolean;
}>();

const emit = defineEmits<{
	update: [version: number];
}>();

const i18n = useI18n();

// Stays set after the dialog closes, so the title keeps the version during the close animation.
const pendingVersion = ref<number>();
// Set at select time too: the version changes while the dialog closes.
const pendingNoUndo = ref(false);
const isConfirmOpen = ref(false);

const label = computed(() =>
	i18n.baseText('nodeSettings.versionPicker.label', { interpolate: { node: props.nodeName } }),
);

const isDeprecated = (version: SelectValue) =>
	typeof version === 'number' && props.deprecated.includes(version);
const isDeprecatedOther = (version: SelectValue) =>
	version !== props.currentVersion && isDeprecated(version);
const isCurrentDeprecated = computed(() => isDeprecated(props.currentVersion));

// Undo and Version History cannot bring back a deprecated version, so only the others count here.
const hasDisabledVersion = computed(() =>
	props.versions.some((version) => version < props.currentVersion && !isDeprecated(version)),
);
const hasDeprecatedOther = computed(() => props.versions.some(isDeprecatedOther));
const footerLines = computed(() =>
	[
		hasDisabledVersion.value && i18n.baseText('nodeSettings.versionPicker.olderDisabled'),
		hasDeprecatedOther.value && i18n.baseText('nodeSettings.versionPicker.deprecatedDisabled'),
	].filter((line) => typeof line === 'string'),
);

const items = computed(() => {
	const toItem = (version: number) => ({
		value: version,
		label: String(version),
		disabled: version < props.currentVersion || isDeprecatedOther(version),
	});
	// A node above the latest version cannot go back to it, so the latest version is not recommended.
	const recommended =
		props.latest !== undefined && props.latest >= props.currentVersion ? props.latest : undefined;
	const groups: Array<SelectGroupItem<number>> = [
		{
			type: 'group',
			label: i18n.baseText('generic.recommended'),
			items: props.versions.filter((version) => version === recommended).map(toItem),
		},
		{
			type: 'group',
			label: i18n.baseText('nodeSettings.versionPicker.previousVersions'),
			items: props.versions.filter((version) => version !== recommended).map(toItem),
		},
	];

	return groups.filter((group) => group.items.length > 0);
});

function onSelect(version: SelectValue | undefined) {
	if (typeof version !== 'number' || version === props.currentVersion) return;
	pendingVersion.value = version;
	pendingNoUndo.value = isCurrentDeprecated.value;
	isConfirmOpen.value = true;
}

function onConfirm() {
	if (!isConfirmOpen.value || pendingVersion.value === undefined) return;
	isConfirmOpen.value = false;
	emit('update', pendingVersion.value);
}

function onOpenChange(open: boolean) {
	if (!open) isConfirmOpen.value = false;
}
</script>

<template>
	<div :class="$style.picker">
		<N8nInputLabel :label="label" :bold="false" size="small" color="text-dark">
			<N8nSelect2
				:model-value="currentVersion"
				:items="items"
				:disabled="disabled"
				size="small"
				:aria-label="label"
				data-test-id="node-version-select"
				@update:model-value="onSelect"
			>
				<template v-if="isCurrentDeprecated" #default>
					<span :class="$style.item">
						{{ currentVersion }}
						<N8nBadge variant="subtle" size="xxsmall" :class="$style.tag">{{
							i18n.baseText('nodeSettings.deprecated')
						}}</N8nBadge>
					</span>
				</template>
				<template #item-label="{ item }">
					<N8nTooltip
						:disabled="!isDeprecatedOther(item.value)"
						:content="i18n.baseText('nodeSettings.versionPicker.deprecatedTooltip')"
					>
						<span :class="$style.item">
							{{ item.label }}
							<N8nBadge
								v-if="item.value === latest"
								variant="subtle"
								size="xxsmall"
								:class="$style.tag"
								>{{ i18n.baseText('nodeSettings.latest') }}</N8nBadge
							>
							<N8nBadge
								v-if="isDeprecated(item.value)"
								variant="subtle"
								size="xxsmall"
								:class="$style.tag"
								>{{ i18n.baseText('nodeSettings.deprecated') }}</N8nBadge
							>
							<N8nText
								v-if="item.value === currentVersion"
								tag="span"
								size="small"
								color="text-light"
							>
								{{ i18n.baseText('nodeSettings.versionPicker.current') }}
							</N8nText>
						</span>
					</N8nTooltip>
				</template>
				<template v-if="footerLines.length" #footer>
					<N8nText tag="div" size="small" color="text-light" :class="$style.footer">
						<div v-for="line in footerLines" :key="line">{{ line }}</div>
					</N8nText>
				</template>
			</N8nSelect2>
		</N8nInputLabel>
		<N8nDialog
			:open="isConfirmOpen"
			size="large"
			:container-class="$style.dialog"
			@update:open="onOpenChange"
		>
			<N8nDialogHeader :class="$style.dialogHeader">
				<N8nDialogTitle>
					{{
						i18n.baseText('nodeSettings.versionPicker.confirm.title', {
							interpolate: { node: nodeName, version: String(pendingVersion) },
						})
					}}
				</N8nDialogTitle>
			</N8nDialogHeader>
			<N8nDialogBody :class="$style.dialogBody">
				<N8nDialogDescription as-child>
					<div :class="$style.dialogText">
						<p>{{ i18n.baseText('nodeSettings.versionPicker.confirm.carryOver') }}</p>
						<p v-if="pendingNoUndo">
							{{ i18n.baseText('nodeSettings.versionPicker.confirm.noUndo') }}
						</p>
						<p v-else>{{ i18n.baseText('nodeSettings.versionPicker.confirm.undo') }}</p>
					</div>
				</N8nDialogDescription>
			</N8nDialogBody>
			<N8nDialogFooter :class="$style.dialogFooter">
				<N8nButton variant="outline" size="medium" @click="onOpenChange(false)">
					{{ i18n.baseText('generic.cancel') }}
				</N8nButton>
				<N8nButton size="medium" data-test-id="node-version-confirm-update" @click="onConfirm">
					{{ i18n.baseText('generic.update') }}
				</N8nButton>
			</N8nDialogFooter>
		</N8nDialog>
	</div>
</template>

<style lang="scss" module>
// Same compact tag as the "New" tag on parameters.
// The doubled class wins over the badge size class, which sets the same variables.
.tag.tag {
	--n8n-badge--height: var(--height--3xs);
	--n8n-badge--padding-inline-start: var(--spacing--4xs);
	--n8n-badge--padding-inline-end: var(--spacing--4xs);
}

// Same layout as the Agents removal confirmation: wide padding and a line above the actions.
.dialog {
	--n8n-dialog-close--size: var(--spacing--lg);
}

.dialogHeader {
	padding: var(--spacing--md) var(--spacing--lg);
	padding-inline-end: calc(var(--spacing--lg) + var(--n8n-dialog-close--size) + var(--spacing--xs));
}

.dialogBody {
	--n8n-dialog-body--padding-block-end: var(--spacing--md);
	padding-inline: var(--spacing--lg);
}

// Both sentences use the dialog description style; the gap replaces paragraph margins.
.dialogBody .dialogText {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	margin: 0;

	// The global reset gives paragraphs a 1.8 line height.
	p {
		margin: 0;
		line-height: inherit;
	}
}

.dialogFooter {
	padding: var(--spacing--md) var(--spacing--lg);
	border-top: var(--border);
}

.picker {
	border-top: var(--border);
	padding: var(--spacing--xs) 0 var(--spacing--2xs) 0;
}

.item {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.footer {
	// The sentence wraps to the width that the rows set. It does not widen the menu.
	width: 0;
	min-width: 100%;
	padding: var(--spacing--2xs) var(--spacing--xs);
	white-space: normal;
}
</style>

<script setup lang="ts">
import { mcpServerSlugFromName, MCP_SERVER_NAME_MAX_LENGTH } from '@n8n/api-types';
import {
	N8nButton,
	N8nCallout,
	N8nCheckbox,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInput,
	N8nInputLabel,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref, useTemplateRef, watch } from 'vue';

import { useMcpServerSlugField } from '../composables/useMcpServerSlugField';
import { useMcpServerUrl } from '../composables/useMcpServerUrl';
import McpServerSlugField from './McpServerSlugField.vue';

const props = defineProps<{
	projectId: string;
	serverId: string;
	name: string;
	slug: string;
	/** Active (non-blocked) people currently connected to this server, or `null` when unknown. */
	activePeopleCount: number | null;
	connectionsLoading?: boolean;
	saving?: boolean;
}>();

const emit = defineEmits<{
	rename: [changes: { name?: string; slug?: string; expectedSlug?: string }];
}>();

const open = defineModel<boolean>('open', { required: true });
const slugConflict = defineModel<{ slug: string; reason: 'taken' | 'reserved' } | null>(
	'slugConflict',
	{ default: null },
);

const i18n = useI18n();
const { serverUrl } = useMcpServerUrl();

const nameValue = ref('');
const openedSlug = ref('');
const changeUrl = ref(false);
const confirmUnknownConnections = ref(false);
const nameInput = useTemplateRef<{ focus: () => void; select: () => void }>('nameInput');

const {
	slug,
	slugEdited,
	finalSlug,
	availability,
	slugCheckFailed,
	slugError,
	onSlugInput,
	setConflict,
	reset: resetSlug,
} = useMcpServerSlugField({
	projectId: () => props.projectId,
	serverId: () => props.serverId,
	enabled: () => open.value && changeUrl.value,
	currentSlug: () => props.slug,
	showEmptyError: () => changeUrl.value,
});

const trimmedName = computed(() => nameValue.value.trim());
const nameChanged = computed(() => trimmedName.value !== props.name);
const slugChanged = computed(() => changeUrl.value && finalSlug.value !== props.slug);
const connectionsCountUnknown = computed(
	() => props.activePeopleCount === null && !props.connectionsLoading,
);

const slugValid = computed(() => {
	if (!changeUrl.value) return true;
	if (finalSlug.value === '') return false;
	if (finalSlug.value === props.slug) return true;
	if (slugConflict.value?.slug === finalSlug.value) return false;
	return availability.value?.available === true || slugCheckFailed.value;
});

const connectionsReady = computed(() => {
	if (!slugChanged.value) return true;
	if (props.connectionsLoading) return false;
	if (props.activePeopleCount === null) return confirmUnknownConnections.value;
	return true;
});

const canSubmit = computed(
	() =>
		trimmedName.value !== '' &&
		(nameChanged.value || slugChanged.value) &&
		slugValid.value &&
		connectionsReady.value &&
		!props.saving,
);

watch(
	open,
	(isOpen) => {
		if (!isOpen) return;
		nameValue.value = props.name;
		openedSlug.value = props.slug;
		changeUrl.value = false;
		confirmUnknownConnections.value = false;
		slugConflict.value = null;
		resetSlug(props.slug);
	},
	{ immediate: true },
);

watch(changeUrl, (enabled) => {
	slugConflict.value = null;
	confirmUnknownConnections.value = false;
	if (enabled) {
		const initial =
			trimmedName.value !== props.name ? mcpServerSlugFromName(nameValue.value) : props.slug;
		resetSlug(initial);
	} else {
		resetSlug(props.slug);
	}
});

watch(
	() => props.activePeopleCount,
	(count) => {
		if (count !== null) confirmUnknownConnections.value = false;
	},
);

watch(nameValue, (value) => {
	if (changeUrl.value && !slugEdited.value) {
		slug.value = mcpServerSlugFromName(value);
	}
});

watch(slugConflict, (conflict) => {
	if (conflict && conflict.slug === finalSlug.value) setConflict(conflict.reason);
});

watch(finalSlug, (value) => {
	if (slugConflict.value && slugConflict.value.slug !== value) slugConflict.value = null;
});

function onOpenAutoFocus(event: Event) {
	event.preventDefault();
	nameInput.value?.focus();
	nameInput.value?.select();
}

function onSubmit() {
	if (!canSubmit.value) return;
	const changes: { name?: string; slug?: string; expectedSlug?: string } = {};
	if (nameChanged.value) changes.name = trimmedName.value;
	if (slugChanged.value) {
		changes.slug = finalSlug.value;
		changes.expectedSlug = openedSlug.value;
	}
	emit('rename', changes);
}
</script>

<template>
	<N8nDialog
		:open="open"
		:header="i18n.baseText('mcpServers.rename.title')"
		:aria-description="i18n.baseText('mcpServers.rename.ariaDescription')"
		size="medium"
		data-test-id="rename-mcp-server-dialog"
		@update:open="(value: boolean) => !saving && (open = value)"
		@open-auto-focus="onOpenAutoFocus"
	>
		<N8nDialogBody :class="$style.form">
			<N8nInputLabel
				:label="i18n.baseText('mcpServers.rename.name')"
				:bold="false"
				size="small"
				input-name="rename-mcp-server-name"
			>
				<N8nInput
					id="rename-mcp-server-name"
					ref="nameInput"
					v-model="nameValue"
					:maxlength="MCP_SERVER_NAME_MAX_LENGTH"
					:disabled="saving"
					data-test-id="rename-mcp-server-name"
					@keydown.enter="onSubmit"
				/>
			</N8nInputLabel>

			<N8nCheckbox
				id="rename-mcp-server-change-url"
				v-model="changeUrl"
				:label="i18n.baseText('mcpServers.rename.changeUrl')"
				:disabled="saving"
				:class="$style.checkbox"
				data-test-id="rename-mcp-server-change-url"
			/>

			<template v-if="changeUrl">
				<McpServerSlugField
					:class="$style.field"
					:slug="slug"
					:final-slug="finalSlug"
					:slug-error="slugError"
					:slug-check-failed="slugCheckFailed"
					:hint-text="i18n.baseText('mcpServers.rename.url.hint')"
					:check-failed-text="i18n.baseText('mcpServers.rename.url.checkFailed')"
					input-id="rename-mcp-server-slug"
					test-id-prefix="rename-mcp-server"
					:disabled="saving"
					@update:slug="onSlugInput"
					@submit="onSubmit"
				/>

				<N8nCallout
					v-if="slugChanged && activePeopleCount !== null && activePeopleCount > 0"
					theme="warning"
					:class="$style.warning"
					data-test-id="rename-mcp-server-connections-warning"
				>
					{{
						i18n.baseText('mcpServers.rename.url.warning', {
							adjustToNumber: activePeopleCount,
							interpolate: { count: String(activePeopleCount) },
						})
					}}
				</N8nCallout>
				<template v-else-if="slugChanged && connectionsCountUnknown">
					<N8nCallout
						theme="warning"
						:class="$style.warning"
						data-test-id="rename-mcp-server-connections-unknown-warning"
					>
						{{ i18n.baseText('mcpServers.rename.url.warningUnknown') }}
					</N8nCallout>
					<N8nCheckbox
						id="rename-mcp-server-confirm-unknown-connections"
						v-model="confirmUnknownConnections"
						:label="i18n.baseText('mcpServers.rename.url.confirmUnknown')"
						:disabled="saving"
						:class="$style.checkbox"
						data-test-id="rename-mcp-server-confirm-unknown-connections"
					/>
				</template>
			</template>
			<N8nText v-else size="small" color="text-light" tag="p" :class="$style.helper">
				{{
					i18n.baseText('mcpServers.rename.urlHint', {
						interpolate: { url: serverUrl(props.slug) },
					})
				}}
			</N8nText>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				variant="ghost"
				:label="i18n.baseText('generic.cancel')"
				:disabled="saving"
				@click="open = false"
			/>
			<N8nButton
				variant="solid"
				:label="i18n.baseText('mcpServers.rename.submit')"
				:disabled="!canSubmit"
				:loading="saving"
				data-test-id="rename-mcp-server-submit"
				@click="onSubmit"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.form {
	display: flex;
	flex-direction: column;
	// With a footer, the dialog sets the body's bottom padding to the focus width. This token adds space.
	--n8n-dialog-body--padding-block-end: var(--spacing--md);
}

.checkbox {
	margin-top: var(--spacing--sm);
}

.field {
	margin-top: var(--spacing--sm);
}

.helper {
	margin-top: var(--spacing--4xs);
	word-break: break-all;
}

.warning {
	margin-top: var(--spacing--sm);
}
</style>

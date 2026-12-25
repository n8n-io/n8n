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
import { useMcpServerNaming } from '../mcp-servers.naming';
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue';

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
const naming = useMcpServerNaming();
const { serverUrl } = useMcpServerUrl();
const nameErrorId = useId();
const confirmErrorId = useId();

const nameValue = ref('');
const openedSlug = ref('');
const changeUrl = ref(false);
const confirmUnknownConnections = ref(false);
const nameValidationFailed = ref(false);
const confirmUnknownError = ref(false);
const connectionsLoadingError = ref(false);
const validating = ref(false);
const nameInput = useTemplateRef<{ focus: () => void; select: () => void }>('nameInput');
const slugField = useTemplateRef<{ focus: () => void }>('slugField');
const confirmCheckboxWrapper = useTemplateRef<HTMLElement>('confirmCheckboxWrapper');

const {
	slug,
	slugEdited,
	finalSlug,
	availability,
	slugCheckFailed,
	slugError,
	onSlugInput,
	checkNow: checkSlugNow,
	setConflict,
	reset: resetSlug,
} = useMcpServerSlugField({
	projectId: () => props.projectId,
	serverId: () => props.serverId,
	enabled: () => open.value && changeUrl.value,
	currentSlug: () => openedSlug.value,
	showEmptyError: () => changeUrl.value,
});

const trimmedName = computed(() => nameValue.value.trim());
const nameChanged = computed(() => trimmedName.value !== props.name);
const slugChanged = computed(() => changeUrl.value && finalSlug.value !== openedSlug.value);
const connectionsCountUnknown = computed(
	() => props.activePeopleCount === null && !props.connectionsLoading,
);
const busy = computed(() => Boolean(props.saving) || validating.value);
const nameError = computed(() =>
	nameValidationFailed.value && trimmedName.value === ''
		? i18n.baseText('mcpServers.rename.name.empty')
		: null,
);

watch(
	open,
	(isOpen) => {
		if (!isOpen) return;
		nameValue.value = props.name;
		openedSlug.value = props.slug;
		changeUrl.value = false;
		confirmUnknownConnections.value = false;
		nameValidationFailed.value = false;
		confirmUnknownError.value = false;
		connectionsLoadingError.value = false;
		validating.value = false;
		slugConflict.value = null;
		resetSlug(props.slug);
	},
	{ immediate: true },
);

watch(changeUrl, (enabled) => {
	slugConflict.value = null;
	confirmUnknownConnections.value = false;
	confirmUnknownError.value = false;
	connectionsLoadingError.value = false;
	if (enabled) {
		const initial =
			trimmedName.value !== props.name ? mcpServerSlugFromName(nameValue.value) : openedSlug.value;
		resetSlug(initial);
	} else {
		resetSlug(openedSlug.value);
	}
});

watch(
	() => props.activePeopleCount,
	(count) => {
		if (count !== null) {
			confirmUnknownConnections.value = false;
			confirmUnknownError.value = false;
		}
	},
);

watch(
	() => props.connectionsLoading,
	(loading) => {
		if (!loading) connectionsLoadingError.value = false;
	},
);

watch(trimmedName, (value) => {
	if (value !== '') nameValidationFailed.value = false;
});

watch(confirmUnknownConnections, (checked) => {
	if (checked) confirmUnknownError.value = false;
});

watch(slugChanged, (changed) => {
	if (!changed) {
		confirmUnknownError.value = false;
		connectionsLoadingError.value = false;
	}
});

watch(nameValue, (value) => {
	if (changeUrl.value && !slugEdited.value) {
		slug.value = mcpServerSlugFromName(value);
	}
});

watch(slugConflict, async (conflict) => {
	if (conflict && conflict.slug === finalSlug.value) {
		setConflict(conflict.reason);
		await nextTick();
		if (open.value && changeUrl.value) slugField.value?.focus();
	}
});

watch(finalSlug, (value) => {
	if (slugConflict.value && slugConflict.value.slug !== value) slugConflict.value = null;
});

function isSlugUnavailable() {
	return slugConflict.value?.slug === finalSlug.value || availability.value?.available === false;
}

function focusConfirmCheckbox() {
	confirmCheckboxWrapper.value?.querySelector<HTMLElement>('[role="checkbox"]')?.focus();
}

function onOpenAutoFocus(event: Event) {
	event.preventDefault();
	nameInput.value?.focus();
	nameInput.value?.select();
}

async function onSubmit() {
	if (busy.value) return;

	if (trimmedName.value === '') {
		nameValidationFailed.value = true;
		nameInput.value?.focus();
		return;
	}

	if (changeUrl.value && finalSlug.value === '') {
		slugField.value?.focus();
		return;
	}

	if (!nameChanged.value && !slugChanged.value) {
		open.value = false;
		return;
	}

	if (slugChanged.value) {
		if (isSlugUnavailable()) {
			slugField.value?.focus();
			return;
		}

		if (props.connectionsLoading) {
			connectionsLoadingError.value = true;
			slugField.value?.focus();
			return;
		}

		if (availability.value === null && !slugCheckFailed.value) {
			const submittedSlug = finalSlug.value;
			validating.value = true;
			try {
				await checkSlugNow();
			} finally {
				validating.value = false;
			}
			if (!open.value || !changeUrl.value || finalSlug.value !== submittedSlug) return;
			if (isSlugUnavailable()) {
				await nextTick();
				slugField.value?.focus();
				return;
			}
			if (props.connectionsLoading) {
				connectionsLoadingError.value = true;
				await nextTick();
				slugField.value?.focus();
				return;
			}
		}

		if (connectionsCountUnknown.value && !confirmUnknownConnections.value) {
			confirmUnknownError.value = true;
			await nextTick();
			focusConfirmCheckbox();
			return;
		}
	}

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
		:header="naming.text('renameTitle')"
		:aria-description="i18n.baseText('mcpServers.rename.ariaDescription')"
		size="medium"
		data-test-id="rename-mcp-server-dialog"
		@update:open="(value: boolean) => !busy && (open = value)"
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
					:disabled="busy"
					:aria-invalid="nameError ? 'true' : undefined"
					:aria-describedby="nameError ? nameErrorId : undefined"
					data-test-id="rename-mcp-server-name"
					@keydown.enter="onSubmit"
				/>
			</N8nInputLabel>
			<N8nText
				v-if="nameError"
				:id="nameErrorId"
				size="small"
				color="danger"
				:class="$style.helper"
				data-test-id="rename-mcp-server-name-error"
			>
				{{ nameError }}
			</N8nText>

			<N8nCheckbox
				id="rename-mcp-server-change-url"
				v-model="changeUrl"
				:label="i18n.baseText('mcpServers.rename.changeUrl')"
				:disabled="busy"
				:class="$style.checkbox"
				data-test-id="rename-mcp-server-change-url"
			/>

			<template v-if="changeUrl">
				<McpServerSlugField
					ref="slugField"
					:class="$style.field"
					:slug="slug"
					:final-slug="finalSlug"
					:slug-error="slugError"
					:slug-check-failed="slugCheckFailed"
					:hint-text="i18n.baseText('mcpServers.rename.url.hint')"
					:check-failed-text="i18n.baseText('mcpServers.rename.url.checkFailed')"
					input-id="rename-mcp-server-slug"
					test-id-prefix="rename-mcp-server"
					:disabled="busy"
					@update:slug="onSlugInput"
					@submit="onSubmit"
				/>

				<N8nText
					v-if="slugChanged && connectionsLoading && connectionsLoadingError"
					role="alert"
					size="small"
					color="danger"
					:class="$style.helper"
					data-test-id="rename-mcp-server-connections-loading-error"
				>
					{{ i18n.baseText('mcpServers.rename.url.connectionsLoadingError') }}
				</N8nText>
				<N8nText
					v-else-if="slugChanged && connectionsLoading"
					role="status"
					size="small"
					color="text-light"
					:class="$style.helper"
					data-test-id="rename-mcp-server-connections-loading"
				>
					{{ i18n.baseText('mcpServers.rename.url.connectionsLoading') }}
				</N8nText>
				<N8nCallout
					v-else-if="slugChanged && activePeopleCount !== null && activePeopleCount > 0"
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
					<div ref="confirmCheckboxWrapper">
						<N8nCheckbox
							id="rename-mcp-server-confirm-unknown-connections"
							v-model="confirmUnknownConnections"
							:label="i18n.baseText('mcpServers.rename.url.confirmUnknown')"
							:disabled="busy"
							:aria-invalid="confirmUnknownError ? 'true' : undefined"
							:aria-describedby="confirmUnknownError ? confirmErrorId : undefined"
							:class="$style.checkbox"
							data-test-id="rename-mcp-server-confirm-unknown-connections"
						/>
					</div>
					<N8nText
						v-if="confirmUnknownError"
						:id="confirmErrorId"
						size="small"
						color="danger"
						:class="$style.helper"
						data-test-id="rename-mcp-server-confirm-unknown-error"
					>
						{{ i18n.baseText('mcpServers.rename.url.confirmUnknownError') }}
					</N8nText>
				</template>
			</template>
			<N8nText v-else size="small" color="text-light" tag="p" :class="$style.helper">
				{{
					i18n.baseText('mcpServers.rename.urlHint', {
						interpolate: { url: serverUrl(openedSlug) },
					})
				}}
			</N8nText>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				variant="ghost"
				:label="i18n.baseText('generic.cancel')"
				:disabled="busy"
				@click="open = false"
			/>
			<N8nButton
				variant="solid"
				:label="i18n.baseText('mcpServers.rename.submit')"
				:disabled="busy"
				:loading="busy"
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

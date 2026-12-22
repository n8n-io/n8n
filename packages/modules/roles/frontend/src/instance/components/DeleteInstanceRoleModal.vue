<script lang="ts" setup>
import { computed, ref, watch } from 'vue';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogDescription,
	N8nDialogTitle,
	N8nSelect2,
	N8nText,
	type SelectOptionBase,
	type SelectValue,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type { Role } from '@n8n/permissions';

defineOptions({ inheritAttrs: false });

const props = defineProps<{
	/** The role being deleted. */
	role: Role | null;
	/** Number of users currently assigned to the role. */
	userCount: number;
	/** Roles the assigned users can be reassigned to (excludes the role being deleted). */
	availableRoles: Role[];
}>();

const emit = defineEmits<{
	confirm: [reassignRoleSlug: string];
}>();

const visible = defineModel<boolean>();
const i18n = useI18n();

// Intentionally starts empty so the admin has to make an active choice.
const selectedRoleSlug = ref<SelectValue | undefined>(undefined);

const roleItems = computed<SelectOptionBase[]>(() =>
	props.availableRoles.map((option) => ({
		value: option.slug,
		label: option.displayName,
	})),
);

// Reset the selection every time the modal is (re)opened.
watch(visible, (isOpen) => {
	if (isOpen) selectedRoleSlug.value = undefined;
});

const selectedRole = computed(() =>
	props.availableRoles.find((r) => r.slug === selectedRoleSlug.value),
);

const userCountText = computed(() =>
	i18n.baseText('roles.instance.action.delete.reassign.userCount', {
		adjustToNumber: props.userCount,
		interpolate: { count: props.userCount },
	}),
);

const confirmLabel = computed(() =>
	selectedRole.value
		? i18n.baseText('roles.instance.action.delete.reassign.confirmWithRole', {
				interpolate: { roleName: selectedRole.value.displayName },
			})
		: i18n.baseText('roles.instance.action.delete.reassign.confirm'),
);

function onCancel() {
	visible.value = false;
}

function onConfirm() {
	const slug = selectedRoleSlug.value;
	if (typeof slug !== 'string' || !slug) return;
	emit('confirm', slug);
}
</script>

<template>
	<N8nDialog v-model:open="visible" size="large" data-test-id="delete-instance-role-modal">
		<N8nDialogHeader>
			<N8nDialogTitle>
				{{
					i18n.baseText('roles.instance.action.delete.reassign.title', {
						interpolate: { roleName: role?.displayName ?? '' },
					})
				}}
			</N8nDialogTitle>
		</N8nDialogHeader>

		<N8nDialogBody :class="$style.content">
			<N8nDialogDescription>
				<strong>{{ userCountText }}</strong>
				{{ i18n.baseText('roles.instance.action.delete.reassign.description') }}
			</N8nDialogDescription>

			<div :class="$style.field">
				<N8nText tag="label" size="medium" color="text-dark">
					{{ i18n.baseText('roles.instance.action.delete.reassign.label') }}
				</N8nText>
				<N8nSelect2
					v-model="selectedRoleSlug"
					:items="roleItems"
					:placeholder="i18n.baseText('roles.instance.action.delete.reassign.placeholder')"
					size="large"
					data-test-id="reassign-role-select"
				/>
			</div>
		</N8nDialogBody>

		<N8nDialogFooter>
			<N8nButton variant="outline" data-test-id="cancel-delete-role" @click="onCancel">
				{{ i18n.baseText('roles.action.cancel') }}
			</N8nButton>
			<N8nButton
				variant="destructive"
				:disabled="!selectedRoleSlug"
				data-test-id="confirm-delete-reassign-role"
				@click="onConfirm"
			>
				{{ confirmLabel }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.content {
	gap: var(--spacing--lg);
}

.field {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}
</style>

<script lang="ts" setup>
import {
	N8nAvatar,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nLink,
	N8nText,
} from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { staticRolesWithScope } from '@n8n/permissions';
import type { IUserResponse, Project } from '@n8n/rest-api-client';
import { useRolesStore } from '@n8n/stores/roles.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { computed, ref, watch } from 'vue';

import {
	CONTACT_DIALOG_COPY,
	POLICY_MANAGE_SCOPE,
	RESTRICTED_TYPE_COPY,
	type ContactAudience,
	type RestrictedTypeKind,
} from '../type-availability-policies.constants';
import { useCloseOnEscape } from '../composables/useCloseOnEscape';
import { useTypeAvailabilityPoliciesStore } from '../type-availability-policies.store';
import {
	TELEMETRY_POLICY_KIND,
	type RestrictedTypeSurface,
} from '../type-availability-policies.telemetry';

const {
	typeName,
	kind = 'node',
	audience,
	project,
	telemetrySource,
} = defineProps<{
	/**
	 * Several names switch to copy that does not assume one node or one credential type.
	 * No name switches to copy that names no type.
	 */
	typeName?: string | string[];
	kind?: RestrictedTypeKind;
	audience: ContactAudience;
	/** Whose project admins to list. Defaults to the open project. */
	project?: Project | null;
	telemetrySource: RestrictedTypeSurface;
}>();

const open = defineModel<boolean>('open', { default: false });

const i18n = useI18n();
const telemetry = useTelemetry();
const usersStore = useUsersStore();
const rolesStore = useRolesStore();
const policiesStore = useTypeAvailabilityPoliciesStore();

const isLoading = ref(false);
let lookupId = 0;

const typeNames = computed(() => (typeName === undefined ? [] : [typeName].flat()));
const typeLabel = computed(() => typeNames.value.join(', '));

/** The copy for the request: no type, several types, or one type of `kind`. */
const variant = computed(() => {
	if (typeNames.value.length === 0) return 'general';
	return typeNames.value.length > 1 ? 'several' : kind;
});

const MAIL_SUBJECT: Record<RestrictedTypeKind | 'several' | 'general', BaseTextKey> = {
	general: 'typeAvailabilityPolicies.contactAdmin.general.mailSubject',
	several: 'typeAvailabilityPolicies.contactAdmin.several.mailSubject',
	node: RESTRICTED_TYPE_COPY.node.mailSubject,
	credential: RESTRICTED_TYPE_COPY.credential.mailSubject,
};

const mailSubject = computed(() =>
	i18n.baseText(MAIL_SUBJECT[variant.value], { interpolate: { nodeType: typeLabel.value } }),
);

type Admin = Pick<IUserResponse, 'id' | 'firstName' | 'lastName'> & { email: string };

function hasEmail<T extends { email?: string | null }>(person: T): person is T & { email: string } {
	return Boolean(person.email);
}

function displayName({ firstName, lastName, email }: Admin): string {
	return [firstName, lastName].filter(Boolean).join(' ') || email;
}

const instanceAdmins = ref<Admin[]>([]);

const projectManagerRoles = computed(() => {
	const scope = POLICY_MANAGE_SCOPE[kind];
	return new Set([
		...staticRolesWithScope('project', scope),
		...rolesStore.roles.project
			.filter((role) => role.scopes.includes(scope))
			.map((role) => role.slug),
	]);
});

const listedProject = computed(() =>
	project === undefined ? policiesStore.policyProject : project,
);

const projectManagers = computed<Admin[]>(() =>
	(listedProject.value?.relations ?? [])
		.filter((relation) => projectManagerRoles.value.has(relation.role))
		.filter(hasEmail),
);

const implicitInstanceAdmins = computed<Admin[]>(() =>
	(listedProject.value?.implicitMembers ?? []).filter(hasEmail),
);

const listedAudience = computed<ContactAudience>(() =>
	audience === 'project' &&
	projectManagers.value.length === 0 &&
	implicitInstanceAdmins.value.length > 0
		? 'instance'
		: audience,
);

const admins = computed(() => {
	if (audience === 'instance') return instanceAdmins.value;
	return listedAudience.value === 'project' ? projectManagers.value : implicitInstanceAdmins.value;
});

const copy = computed(() => CONTACT_DIALOG_COPY[listedAudience.value]);
const description = computed(() =>
	i18n.baseText(copy.value.description[variant.value], {
		interpolate: { nodeType: typeLabel.value },
	}),
);

watch(
	open,
	(isOpen) => {
		if (!isOpen) return;
		telemetry.track(TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_OPENED_CONTACT_ADMIN_DIALOG, {
			kind: TELEMETRY_POLICY_KIND[kind],
			audience: listedAudience.value,
			source: telemetrySource,
			restricted_type_count: typeNames.value.length,
		});
	},
	{ immediate: true },
);

watch(
	() => open.value && audience !== 'project',
	async (needsInstanceAdmins) => {
		if (!needsInstanceAdmins) {
			lookupId++;
			isLoading.value = false;
			return;
		}

		// A reopen can start a second lookup before the first resolves; only the latest one ends loading.
		const id = ++lookupId;
		isLoading.value = true;
		const users = await usersStore
			.fetchUsers({ filter: { scope: POLICY_MANAGE_SCOPE[kind] } })
			.catch(() => []);
		if (id !== lookupId) return;
		instanceAdmins.value = users.filter((user) => !user.isPendingUser).filter(hasEmail);
		isLoading.value = false;
	},
	{ immediate: true },
);

useCloseOnEscape(open, () => (open.value = false));

function onAdminEmailClick() {
	telemetry.track(TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_CLICKED_ADMIN_EMAIL, {
		kind: TELEMETRY_POLICY_KIND[kind],
		audience: listedAudience.value,
		source: telemetrySource,
		admin_count: admins.value.length,
	});
}

function mailtoHref(email: string): string {
	return `mailto:${email}?subject=${encodeURIComponent(mailSubject.value)}`;
}
</script>

<template>
	<N8nDialog
		v-model:open="open"
		:header="i18n.baseText(copy.title)"
		size="medium"
		stacked
		data-test-id="contact-admin-modal"
	>
		<N8nDialogBody :class="$style.body">
			<N8nDialogDescription>{{ description }}</N8nDialogDescription>
			<N8nLoading v-if="isLoading" :rows="2" variant="p" />
			<ul v-else-if="admins.length" :class="$style.list" data-test-id="contact-admin-list">
				<li v-for="admin in admins" :key="admin.id" :class="$style.admin">
					<N8nAvatar :first-name="admin.firstName" :last-name="admin.lastName" size="small" />
					<div :class="$style.identity">
						<N8nText size="medium" color="text-dark">{{ displayName(admin) }}</N8nText>
						<N8nLink
							:to="mailtoHref(admin.email)"
							size="small"
							theme="text"
							@click="onAdminEmailClick"
						>
							{{ admin.email }}
						</N8nLink>
					</div>
				</li>
			</ul>
			<N8nText v-else tag="p" size="small" color="text-base" data-test-id="contact-admin-empty">
				{{ i18n.baseText(copy.empty) }}
			</N8nText>
		</N8nDialogBody>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	max-height: 400px;
}

.list {
	list-style: none;
	margin: 0;
	padding: 0;
	display: flex;
	flex-direction: column;
}

.admin {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	padding: var(--spacing--xs) 0;
	border-bottom: var(--border);

	&:last-child {
		border-bottom: none;
	}
}

.identity {
	display: flex;
	flex-direction: column;
	min-width: 0;
}
</style>

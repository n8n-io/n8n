<script lang="ts" setup>
import { computed, nextTick, ref, useAttrs } from 'vue';

import { useI18n } from '../../composables/useI18n';
import type { IUser, SelectSize } from '../../types';
import type { ComboboxOptionBase } from '../../v2/components/Combobox/Combobox.types';
import N8nCombobox2 from '../../v2/components/Combobox/Combobox.vue';
import N8nAvatar from '../N8nAvatar';
import N8nUserInfo from '../N8nUserInfo';

defineOptions({ inheritAttrs: false });

interface UserSelectProps {
	users?: IUser[];
	modelValue?: string;
	ignoreIds?: string[];
	currentUserId?: string;
	placeholder?: string;
	size?: Exclude<SelectSize, 'xlarge'>;
	remote?: boolean;
	remoteMethod?: (query: string) => void;
	loading?: boolean;
	/** Set to false to keep the dropdown in the local stacking context, e.g. inside N8nDialog */
	teleported?: boolean;
	/** Show only the name of the selected user. The options still show the email. */
	hideEmailInLabel?: boolean;
	/** Show the avatar of the selected user before the name. */
	showAvatar?: boolean;
	/** Show the border only on hover and focus, for a picker inside a table row or a list. */
	borderless?: boolean;
	disabled?: boolean;
	clearable?: boolean;
	id?: string;
}

const props = withDefaults(defineProps<UserSelectProps>(), {
	users: () => [],
	modelValue: '',
	ignoreIds: () => [],
	currentUserId: '',
	remote: false,
	loading: false,
	teleported: true,
	hideEmailInLabel: false,
	showAvatar: false,
	borderless: false,
	disabled: false,
	clearable: false,
});

const emit = defineEmits<{
	blur: [];
	focus: [];
	/** Emit the selected user ID. */
	'update:modelValue': [value: string];
}>();

const attrs = useAttrs();
const { t } = useI18n();

// The field spinner follows this flag, so one shared loading prop spins only the open row.
const open = ref(false);
const query = ref('');
const combobox = ref<{ focusOnInput: () => void } | null>(null);

function focusOnInput() {
	combobox.value?.focusOnInput();
}

defineExpose({ focusOnInput });

const onUpdateModelValue = async (value: string) => {
	emit('update:modelValue', value);
	await nextTick();
	if (!value || props.modelValue || props.users.some((user) => user.id === value)) return;

	// Keep add-user pickers ready after the parent removes the added user from the options.
	// The field stays controlled at an empty value, so clear the label the selection wrote.
	focusOnInput();
	await nextTick();
	const active = document.activeElement;
	if (active instanceof HTMLInputElement && active.value !== '') {
		active.value = '';
		active.dispatchEvent(new InputEvent('input', { bubbles: true, data: null }));
	}
	open.value = true;
};

function onSelect(value: string | string[] | undefined) {
	if (typeof value !== 'string') {
		void onUpdateModelValue('');
		return;
	}
	void onUpdateModelValue(value);
}

function onSearchTerm(value: string) {
	query.value = value;
	if (props.remote) {
		props.remoteMethod?.(value);
	}
}

function matchesQuery(user: IUser, term: string): boolean {
	if (user.fullName && user.email && user.fullName.toLowerCase().includes(term.toLowerCase())) {
		return true;
	}
	return user.email?.includes(term) ?? false;
}

const visibleUsers = computed(() => {
	const available = props.users.filter((user) => !props.ignoreIds.includes(user.id));
	if (props.remote) return available;
	const matching = available.filter((user) => matchesQuery(user, query.value));
	// The open menu shows matches only. The closed field reads its label from items,
	// so the selected user stays in that list after the menu closes.
	if (open.value) return matching;
	const selected = available.find((user) => user.id === props.modelValue);
	if (!selected || matching.some((user) => user.id === selected.id)) return matching;
	return [...matching, selected];
});

const sortedUsers = computed(() =>
	[...visibleUsers.value].sort((a: IUser, b: IUser) => {
		if (a.lastName && b.lastName && a.lastName !== b.lastName) {
			return a.lastName > b.lastName ? 1 : -1;
		}
		if (a.firstName && b.firstName && a.firstName !== b.firstName) {
			return a.firstName > b.firstName ? 1 : -1;
		}

		if (!a.email || !b.email) {
			throw new Error('Expected all users to have email');
		}

		return a.email > b.email ? 1 : -1;
	}),
);

const usersById = computed(() => new Map(props.users.map((user) => [user.id, user])));

function getLabel(user: IUser) {
	if (!user.fullName) return user.email ?? '';
	return props.hideEmailInLabel ? user.fullName : `${user.fullName} (${user.email})`;
}

const items = computed<ComboboxOptionBase[]>(() =>
	sortedUsers.value.flatMap((user) => {
		const label = getLabel(user);
		if (!user.id || !label) return [];
		return [
			{
				value: user.id,
				label,
				disabled: user.disabled,
				id: `user-select-option-id-${user.id}`,
				icon: props.showAvatar ? 'user' : undefined,
			},
		];
	}),
);

function userFor(id: string) {
	return usersById.value.get(id);
}

function avatarNames(id: string) {
	const user = userFor(id);
	if (!user) return {};
	if (user.firstName || user.lastName) {
		return { firstName: user.firstName, lastName: user.lastName };
	}
	return { firstName: user.fullName };
}

const selectedUser = computed(() => props.users.find((user) => user.id === props.modelValue));
const showSelectedAvatar = computed(() => props.showAvatar && !!selectedUser.value);
</script>

<template>
	<N8nCombobox2
		ref="combobox"
		v-model:open="open"
		data-test-id="user-select-trigger"
		v-bind="attrs"
		:id="id"
		:model-value="modelValue"
		:items="items"
		:placeholder="placeholder || t('nds.userSelect.selectUser')"
		:empty-text="t('nds.userSelect.noMatchingUsers')"
		:size="size"
		:loading="loading && open"
		:teleported="teleported"
		:disabled="disabled"
		:clearable="clearable"
		remote
		:class="{ [$style.withAvatar]: showSelectedAvatar, [$style.borderless]: borderless }"
		@blur="emit('blur')"
		@focus="emit('focus')"
		@update:model-value="onSelect"
		@update:search-term="onSearchTerm"
	>
		<template v-if="$slots.prefix" #prefix>
			<slot name="prefix" />
		</template>
		<template v-if="showAvatar" #item-leading="{ item }">
			<N8nAvatar size="xsmall" v-bind="avatarNames(item.value)" data-test-id="user-select-avatar" />
		</template>
		<template #item-label="{ item }">
			<N8nUserInfo
				v-if="userFor(item.value)"
				v-bind="userFor(item.value)"
				:is-current-user="currentUserId === item.value"
			/>
		</template>
	</N8nCombobox2>
</template>

<style lang="scss" module>
.withAvatar {
	align-items: center;
}

.borderless:not(:hover, :focus-within) {
	box-shadow: none;
	background-color: transparent;
}
</style>

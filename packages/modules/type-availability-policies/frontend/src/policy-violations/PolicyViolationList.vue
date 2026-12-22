<script setup lang="ts" generic="T extends PolicyViolationListItem">
import { computed } from 'vue';
import {
	DEPRECATED_NODE_VERSION_CHECK_ID,
	POLICY_VIOLATION_KIND,
	POLICY_VIOLATION_MANAGED_BY,
} from '@n8n/api-types';
import { N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';

import type { PolicyViolationListItem } from './policyViolations';
import { isRestrictionScope, SCOPE_LABEL_KEY } from '../type-availability-policies.constants';

const props = withDefaults(
	defineProps<{
		violations: T[];
		isJumpable?: (violation: T) => boolean;
		labelOf?: (violation: T) => string | undefined;
		/** Names the Settings tab for a node that can move off a deprecated version. */
		versionMoveHint?: boolean;
	}>(),
	{ isJumpable: () => false, labelOf: () => undefined, versionMoveHint: false },
);

const emit = defineEmits<{ jump: [violation: T] }>();

const i18n = useI18n();

const NAME_KEY_BY_KIND: Record<string, BaseTextKey | undefined> = {
	[POLICY_VIOLATION_KIND.nodeTypeUnavailable]: 'typeAvailabilityPolicies.violations.nodeType',
	[POLICY_VIOLATION_KIND.credentialTypeUnavailable]:
		'typeAvailabilityPolicies.violations.credentialType',
	[POLICY_VIOLATION_KIND.nodeTypeDeprecated]: 'typeAvailabilityPolicies.violations.nodeType',
};

/**
 * Headings for kinds that no admin policy sets: n8n policies and kinds without a scope. Their
 * items can then stay as short as scoped ones.
 */
const HEADING_KEY_BY_KIND: Record<string, BaseTextKey | undefined> = {
	[POLICY_VIOLATION_KIND.nodeTypeDeprecated]:
		'typeAvailabilityPolicies.violations.deprecatedHeading',
	[POLICY_VIOLATION_KIND.nodeTypeUnavailable]:
		'typeAvailabilityPolicies.violations.unavailableHeading',
};

const SCOPE_ORDER = ['instance', 'project'];

type Item = { key: string; text: string; violation: T; jumpable: boolean };
type Group = {
	id: string;
	scope: string | undefined;
	heading: string | undefined;
	items: Item[];
};

function itemText(violation: T): string {
	const { kind, subject, message } = violation;
	const key = NAME_KEY_BY_KIND[kind];
	if (!subject || !key) return message ?? subject ?? kind;

	return i18n.baseText(key, { interpolate: { name: props.labelOf(violation) ?? subject } });
}

function scopeHeading(scope: string | undefined): string | undefined {
	if (!scope) return undefined;

	return isRestrictionScope(scope) ? i18n.baseText(SCOPE_LABEL_KEY[scope]) : scope;
}

function groupOf({ scope, kind, managedBy, checkId }: T): Omit<Group, 'items'> {
	// The scope headings name an admin policy, so an n8n policy groups by its kind instead.
	if (scope && managedBy !== POLICY_VIOLATION_MANAGED_BY.n8n) {
		return { id: `scope:${scope}`, scope, heading: scopeHeading(scope) };
	}
	if (props.versionMoveHint && checkId === DEPRECATED_NODE_VERSION_CHECK_ID) {
		return {
			id: `check:${checkId}`,
			scope: undefined,
			heading: i18n.baseText('typeAvailabilityPolicies.violations.deprecatedVersionHeading'),
		};
	}

	const key = HEADING_KEY_BY_KIND[kind];
	return key
		? { id: `kind:${kind}`, scope: undefined, heading: i18n.baseText(key) }
		: { id: '', scope: undefined, heading: undefined };
}

function scopeRank(scope: string | undefined): number {
	if (!scope) return SCOPE_ORDER.length + 1;

	const index = SCOPE_ORDER.indexOf(scope);
	return index === -1 ? SCOPE_ORDER.length : index;
}

const groups = computed(() => {
	const byId = new Map<string, Group>();

	for (const violation of props.violations) {
		const text = itemText(violation);
		const key = `${violation.subjectType ?? ''}:${violation.subject ?? ''}:${text}`;
		const { id, scope, heading } = groupOf(violation);

		let group = byId.get(id);
		if (!group) {
			group = { id, scope, heading, items: [] };
			byId.set(id, group);
		}

		if (group.items.some((item) => item.key === key)) continue;
		group.items.push({ key, text, violation, jumpable: props.isJumpable(violation) });
	}

	return [...byId.values()].sort((a, b) => scopeRank(a.scope) - scopeRank(b.scope));
});
</script>

<template>
	<div :class="$style.list">
		<section
			v-for="group in groups"
			:key="group.id"
			:class="$style.group"
			data-test-id="policy-violation-group"
		>
			<N8nText
				v-if="group.heading"
				tag="p"
				size="small"
				color="text-light"
				data-test-id="policy-violation-scope"
			>
				{{ group.heading }}
			</N8nText>
			<ul :class="$style.items">
				<li
					v-for="item in group.items"
					:key="item.key"
					:class="$style.item"
					data-test-id="policy-violation"
				>
					<button
						v-if="item.jumpable"
						type="button"
						:class="$style.jump"
						:title="i18n.baseText('typeAvailabilityPolicies.violations.jump')"
						data-test-id="policy-violation-jump"
						@click="emit('jump', item.violation)"
					>
						<N8nText size="small" color="primary">{{ item.text }}</N8nText>
					</button>
					<N8nText v-else size="small" color="text-dark">{{ item.text }}</N8nText>
				</li>
			</ul>
		</section>
	</div>
</template>

<style lang="scss" module>
.list {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.group {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.items {
	margin: 0;
	padding-left: var(--spacing--sm);
	list-style: disc;
}

.item + .item {
	margin-top: var(--spacing--5xs);
}

.jump {
	padding: 0;
	border: 0;
	background: none;
	cursor: pointer;
	text-align: left;

	&:hover,
	&:focus-visible {
		text-decoration: underline;
	}
}
</style>

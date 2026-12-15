import type {
	CredentialTypeAvailabilityScope,
	NodeTypeAvailabilityScope,
	ProjectPolicySummary,
} from '@n8n/api-types';
import type { Project } from '@n8n/rest-api-client';
import { vi } from 'vitest';

import { useTypeAvailabilityPoliciesStore } from '../type-availability-policies.store';

/**
 * Makes the active pinia's policy store report these node types as restricted. Call after
 * `setActivePinia` (or after rendering with the pinia the component uses).
 */
export function mockRestrictedNodeTypes(
	restricted: Record<string, NodeTypeAvailabilityScope> = {},
): void {
	vi.spyOn(useTypeAvailabilityPoliciesStore(), 'getNodeTypeAvailability').mockImplementation(
		(name) => {
			const scope = restricted[name];
			return scope ? { name, available: false, scope } : { name, available: true };
		},
	);
}

/** The credential-type counterpart of `mockRestrictedNodeTypes`. */
export function mockRestrictedCredentialTypes(
	restricted: Record<string, CredentialTypeAvailabilityScope> = {},
): void {
	vi.spyOn(useTypeAvailabilityPoliciesStore(), 'getCredentialTypeAvailability').mockImplementation(
		(name) => {
			const scope = restricted[name];
			return scope ? { name, available: false, scope } : { name, available: true };
		},
	);
}

export function mockPolicyProject(project: Pick<Project, 'type'> & Partial<Project>): void {
	useTypeAvailabilityPoliciesStore().policyProject = {
		id: 'project-1',
		name: 'Acme',
		icon: null,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		relations: [],
		scopes: [],
		rolesManaged: false,
		...project,
	};
}

// Element Plus selects do not open in jsdom, so the stub shows the value and picks the other one.
export const typeAccessSelectStub = {
	props: ['modelValue', 'label', 'loading', 'disabled'],
	emits: ['update:modelValue'],
	template:
		'<button data-test-id="type-access-select" :data-value="modelValue" :data-loading="loading" :disabled="disabled" @click="$emit(\'update:modelValue\', modelValue === \'deny\' ? \'allow\' : \'deny\')">{{ label }}</button>',
};

export const contactAdminModalStub = {
	props: ['open', 'typeName', 'audience', 'kind', 'telemetrySource'],
	emits: ['update:open'],
	template:
		'<div v-if="open" data-test-id="contact-admin-modal" :data-audience="audience" :data-kind="kind" :data-telemetry-source="telemetrySource">{{ typeName }}<button data-test-id="contact-admin-close" @click="$emit(\'update:open\', false)" /></div>',
};

/** A policy warning for an allow rule that the instance restricts. */
export const blockedByInstance = (ruleId: string) => ({
	kind: 'blockedByInstance' as const,
	ruleId,
});

export function mockProjectPolicy(
	overrides: Partial<ProjectPolicySummary> & Pick<ProjectPolicySummary, 'projectId' | 'name'>,
): ProjectPolicySummary {
	const kind = { restricted: 0, optedIn: 0, effective: { allowed: 10, restricted: 0 }, version: 0 };
	return {
		icon: null,
		memberCount: 1,
		hasPolicy: false,
		updatedAt: null,
		node: kind,
		credential: kind,
		...overrides,
	};
}

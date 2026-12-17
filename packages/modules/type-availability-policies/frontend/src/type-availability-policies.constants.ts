import type { NodeTypeAvailabilityScope } from '@n8n/api-types';
import type { BaseTextKey } from '@n8n/i18n';
import type { Scope } from '@n8n/permissions';

/** Must stay the same as the backend module id: `settings.activeModules` is keyed by it. */
export const TYPE_AVAILABILITY_POLICIES_MODULE_ID = 'type-availability-policies';

/** The backend module id of workflow reviews. The transfer preview also reports its move rule. */
export const WORKFLOW_REVIEWS_MODULE_ID = 'workflow-reviews';

export const TYPE_AVAILABILITY_POLICIES_STORE_ID = 'typeAvailabilityPolicies';

export const INSTANCE_POLICY_STORE_ID = 'typeAvailabilityInstancePolicy';

export const PROJECT_POLICY_STORE_ID = 'typeAvailabilityProjectPolicy';

export const RESTRICT_REVIEW_STORE_ID = 'typeAvailabilityRestrictReview';

export const RESTRICTED_NODE_POPOVER_WIDTH = 254;

/** The default gap between the popover card and the row it explains. */
export const RESTRICTED_NODE_POPOVER_SIDE_OFFSET = 24;

export const SCOPE_LABEL_KEY: Record<NodeTypeAvailabilityScope, BaseTextKey> = {
	instance: 'typeAvailabilityPolicies.restrictedNode.scope.instance',
	project: 'typeAvailabilityPolicies.restrictedNode.scope.project',
};

export function isRestrictionScope(scope: string): scope is NodeTypeAvailabilityScope {
	return Object.hasOwn(SCOPE_LABEL_KEY, scope);
}

export type RestrictedTypeKind = 'node' | 'credential';

export const RESTRICTED_TYPE_COPY: Record<
	RestrictedTypeKind,
	{ title: BaseTextKey; mailSubject: BaseTextKey }
> = {
	node: {
		title: 'typeAvailabilityPolicies.restrictedNode.title',
		mailSubject: 'typeAvailabilityPolicies.contactAdmin.mailSubject',
	},
	credential: {
		title: 'typeAvailabilityPolicies.restrictedCredentialType.title',
		mailSubject: 'typeAvailabilityPolicies.contactAdmin.credentialType.mailSubject',
	},
};

export const POLICY_MANAGE_SCOPE = {
	node: 'nodeTypePolicy:manage',
	credential: 'credentialTypePolicy:manage',
} as const satisfies Record<RestrictedTypeKind, Scope>;

/** Owned by this module, so the shell links to the pages without holding one of their identifiers. */
export const POLICIES_LANDING_VIEW = 'TypeAvailabilityPoliciesView';
export const INSTANCE_POLICY_VIEW = 'TypeAvailabilityInstancePolicyView';
export const PROJECT_POLICY_VIEW = 'TypeAvailabilityProjectPolicyView';
export const PROJECT_POLICIES_VIEW = 'TypeAvailabilityProjectPoliciesView';

export const INSTANCE_POLICY_DOCS_URL =
	'https://docs.n8n.io/administer/manage-users-and-access/control-node-availability';

/** The order of the tabs on the instance policy page. */
export const POLICY_KINDS = ['node', 'credential'] as const satisfies RestrictedTypeKind[];

export const POLICY_TAB_LABEL_KEY: Record<RestrictedTypeKind, BaseTextKey> = {
	node: 'typeAvailabilityPolicies.instancePolicy.tabs.node',
	credential: 'typeAvailabilityPolicies.instancePolicy.tabs.credential',
};

export type ContactAudience = NodeTypeAvailabilityScope;

export type RestrictionContact = ContactAudience | 'optIn';

export type RestrictionNextStep = 'contact' | 'replace';

export const RESTRICTION_CONTACT_COPY: Record<
	RestrictionContact,
	{
		audience: ContactAudience;
		action: BaseTextKey;
		popoverDescription: Record<RestrictedTypeKind, BaseTextKey>;
		nextStep: Record<RestrictionNextStep, BaseTextKey>;
		severalNextStep: BaseTextKey;
	}
> = {
	instance: {
		audience: 'instance',
		action: 'typeAvailabilityPolicies.restrictedNode.contactAdmin',
		popoverDescription: {
			node: 'typeAvailabilityPolicies.restrictedNode.popover.description',
			credential: 'typeAvailabilityPolicies.restrictedCredentialType.popover.description',
		},
		nextStep: {
			contact: 'typeAvailabilityPolicies.restrictedNode.nextStep.contact',
			replace: 'typeAvailabilityPolicies.restrictedNode.nextStep.replace',
		},
		severalNextStep: 'typeAvailabilityPolicies.restrictedNodes.nextStep',
	},
	project: {
		audience: 'project',
		action: 'typeAvailabilityPolicies.restrictedNode.contactProjectAdmin',
		popoverDescription: {
			node: 'typeAvailabilityPolicies.restrictedNode.popover.description.project',
			credential: 'typeAvailabilityPolicies.restrictedCredentialType.popover.description.project',
		},
		nextStep: {
			contact: 'typeAvailabilityPolicies.restrictedNode.nextStep.project.contact',
			replace: 'typeAvailabilityPolicies.restrictedNode.nextStep.project.replace',
		},
		severalNextStep: 'typeAvailabilityPolicies.restrictedNodes.nextStep.project',
	},
	optIn: {
		audience: 'project',
		action: 'typeAvailabilityPolicies.restrictedNode.contactProjectAdmin',
		popoverDescription: {
			node: 'typeAvailabilityPolicies.restrictedNode.popover.description.optIn',
			credential: 'typeAvailabilityPolicies.restrictedCredentialType.popover.description.optIn',
		},
		nextStep: {
			contact: 'typeAvailabilityPolicies.restrictedNode.nextStep.optIn.contact',
			replace: 'typeAvailabilityPolicies.restrictedNode.nextStep.optIn.replace',
		},
		severalNextStep: 'typeAvailabilityPolicies.restrictedNodes.nextStep.optIn',
	},
};

export const CONTACT_DIALOG_COPY: Record<
	ContactAudience,
	{
		title: BaseTextKey;
		empty: BaseTextKey;
		/** `general` is for a request that names no type. */
		description: Record<RestrictedTypeKind | 'several' | 'general', BaseTextKey>;
	}
> = {
	instance: {
		title: 'typeAvailabilityPolicies.contactAdmin.title',
		empty: 'typeAvailabilityPolicies.contactAdmin.empty',
		description: {
			node: 'typeAvailabilityPolicies.contactAdmin.description',
			credential: 'typeAvailabilityPolicies.contactAdmin.credentialType.description',
			several: 'typeAvailabilityPolicies.contactAdmin.several.description',
			general: 'typeAvailabilityPolicies.contactAdmin.general.description',
		},
	},
	project: {
		title: 'typeAvailabilityPolicies.contactProjectAdmin.title',
		empty: 'typeAvailabilityPolicies.contactProjectAdmin.empty',
		description: {
			node: 'typeAvailabilityPolicies.contactProjectAdmin.description',
			credential: 'typeAvailabilityPolicies.contactProjectAdmin.credentialType.description',
			several: 'typeAvailabilityPolicies.contactProjectAdmin.several.description',
			general: 'typeAvailabilityPolicies.contactProjectAdmin.general.description',
		},
	},
};

/** Who decides the access of a type in a project. `lockedByInstance` rows cannot change there. */
export type TypeAccessSetBy = 'instance' | 'project' | 'lockedByInstance';

export const SET_BY_LABEL_KEY: Record<TypeAccessSetBy, BaseTextKey> = {
	instance: 'typeAvailabilityPolicies.policyAccess.table.setBy.instance',
	project: 'typeAvailabilityPolicies.policyAccess.table.setBy.project',
	lockedByInstance: 'typeAvailabilityPolicies.policyAccess.table.setBy.lockedByInstance',
};

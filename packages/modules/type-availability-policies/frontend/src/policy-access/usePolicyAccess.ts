import type { TypeAccessChange } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { toValue, type MaybeRefOrGetter } from 'vue';

import type { PolicyLoadResult, PolicySaveResult } from './policyAccessState';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

/** What the toasts need from the state of one scope. */
type PolicyAccessStore = {
	load: (kinds: readonly RestrictedTypeKind[]) => Promise<PolicyLoadResult>;
	loadAccess: (kinds: readonly RestrictedTypeKind[]) => Promise<unknown[]>;
	setAccess: (
		kind: RestrictedTypeKind,
		changes: readonly TypeAccessChange[],
	) => Promise<PolicySaveResult>;
};

/**
 * Loads and saves the policy of one scope, and tells the admin when a call did not go through.
 * The texts keep their `instancePolicy` keys: both scopes show the same messages.
 */
export function usePolicyAccess(
	store: PolicyAccessStore,
	kinds: MaybeRefOrGetter<readonly RestrictedTypeKind[]>,
) {
	const toast = useToast();
	const i18n = useI18n();

	async function load(): Promise<void> {
		const {
			errors: [error],
			accessErrors: [accessError],
		} = await store.load(toValue(kinds));
		if (error !== undefined) {
			toast.showError(error, i18n.baseText('typeAvailabilityPolicies.instancePolicy.loadError'));
		}
		if (accessError !== undefined) showAccessError(accessError);
	}

	/** Reads the access of the types again, for example after an earlier read failed. */
	async function loadAccess(): Promise<void> {
		const [error] = await store.loadAccess(toValue(kinds));
		if (error !== undefined) showAccessError(error);
	}

	function showAccessError(error: unknown) {
		toast.showError(
			error,
			i18n.baseText('typeAvailabilityPolicies.instancePolicy.accessLoadError'),
		);
	}

	/** Gives every type in `typeNames` the same access, as `setAccess` does. */
	async function setAccessMany(
		kind: RestrictedTypeKind,
		typeNames: readonly string[],
		action: TypeAccessChange['access'],
	): Promise<PolicySaveResult> {
		return await setAccess(
			kind,
			typeNames.map((type) => ({ type, access: action })),
		);
	}

	/**
	 * Saves the changes in one write, so either all of them apply or none does. Tells the admin when
	 * the write did not save.
	 */
	async function setAccess(
		kind: RestrictedTypeKind,
		changes: readonly TypeAccessChange[],
	): Promise<PolicySaveResult> {
		const result = await store.setAccess(kind, changes);

		if (result.status === 'changed') {
			toast.showMessage({
				type: 'warning',
				title: i18n.baseText('typeAvailabilityPolicies.instancePolicy.changed.title'),
				message: i18n.baseText('typeAvailabilityPolicies.instancePolicy.changed.message'),
			});
		} else if (result.status === 'notEditable' && result.sent) {
			// Not `showError`: it adds the server message, which names attachments that this page
			// does not show.
			toast.showMessage({
				type: 'error',
				title: i18n.baseText('typeAvailabilityPolicies.instancePolicy.saveError'),
				message: i18n.baseText('typeAvailabilityPolicies.instancePolicy.notEditable.message'),
				duration: 0,
			});
		} else if (result.status === 'failed') {
			toast.showError(
				result.error,
				i18n.baseText('typeAvailabilityPolicies.instancePolicy.saveError'),
			);
		}

		if (
			(result.status === 'saved' || result.status === 'changed') &&
			result.accessError !== undefined
		) {
			showAccessError(result.accessError);
		}

		return result;
	}

	return { load, loadAccess, setAccess, setAccessMany };
}

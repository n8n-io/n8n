import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, shallowRef } from 'vue';

import { credentialTypeIcon, FALLBACK_TYPE_ICON } from './credentialTypeIcon';
import { FALLBACK_NODE_TYPE_ICON, nodeTypeIcon } from './nodeTypeIcon';
import type { TypeIcon } from './typeAccessTable.types';
import { useAppliedTheme } from '../composables/useAppliedTheme';
import {
	fetchCredentialTypeSummaries,
	fetchNodeTypeSummaries,
	summarizeNodeTypes,
	type CredentialTypeSummary,
	type NodeTypeSummary,
} from '../type-availability-policies.api';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

/** The name and the icon that a row of the policy table shows for a type. */
type TypeDecoration = { displayName: string; icon: TypeIcon };

/**
 * The display names and icons of the types of one kind, looked up by type name. A type without a
 * summary shows its name and a generic icon. Call `load` when the tab opens.
 *
 * `ready` is false until the summaries of node types load, so that the rows do not show type names
 * first. Credential types never wait: their rows show at once and the names follow.
 */
export function useTypeDecorations(kind: RestrictedTypeKind) {
	const rootStore = useRootStore();
	const theme = useAppliedTheme();

	const nodeSummaries = shallowRef<ReadonlyMap<string, NodeTypeSummary> | null>(null);
	const credentialSummaries = shallowRef<ReadonlyMap<string, CredentialTypeSummary>>(new Map());

	const ready = computed(() => kind === 'credential' || nodeSummaries.value !== null);

	// Kept apart from the rows, so that a change of access does not resolve every icon again.
	const decorations = computed(() => {
		const byName = new Map<string, TypeDecoration>();
		if (kind === 'node') {
			for (const [name, summary] of nodeSummaries.value ?? []) {
				byName.set(name, {
					displayName: summary.displayName,
					icon: nodeTypeIcon(summary, theme.value, rootStore.baseUrl),
				});
			}
		} else {
			for (const [name, summary] of credentialSummaries.value) {
				byName.set(name, {
					displayName: summary.displayName,
					icon:
						credentialTypeIcon(credentialSummaries.value, name, theme.value, rootStore.baseUrl) ??
						FALLBACK_TYPE_ICON,
				});
			}
		}
		return byName;
	});

	const fallbackIcon = kind === 'node' ? FALLBACK_NODE_TYPE_ICON : FALLBACK_TYPE_ICON;

	function decorationOf(name: string): TypeDecoration {
		return decorations.value.get(name) ?? { displayName: name, icon: fallbackIcon };
	}

	// With the data worker flag on, the shell's node types are the only source of node types.
	async function readNodeSummaries(): Promise<ReadonlyMap<string, NodeTypeSummary>> {
		if (capabilityRegistry.tryUse(capabilities.nodeTypesFromDataWorker)?.() !== true) {
			return await fetchNodeTypeSummaries(rootStore.baseUrl);
		}
		const typeDescriptions = capabilityRegistry.use(capabilities.typeDescriptions);
		await typeDescriptions.load();
		return summarizeNodeTypes(typeDescriptions.nodeTypes());
	}

	async function load(): Promise<void> {
		try {
			if (kind === 'node') {
				nodeSummaries.value = await readNodeSummaries();
			} else {
				credentialSummaries.value = await fetchCredentialTypeSummaries(rootStore.baseUrl);
			}
		} catch {
			// The rows show the type names and a generic icon instead.
			if (kind === 'node') nodeSummaries.value = new Map();
		}
	}

	return { ready, decorationOf, load };
}

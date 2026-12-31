import { computed, shallowRef, type Ref } from 'vue';
import isEqual from 'lodash/isEqual';
import { deepCopy, versionedSettingsEqual } from 'n8n-workflow';
import type { IWorkflowDb } from '@/Interface';
import type { WorkflowVersion } from '@n8n/rest-api-client';
import type { useWorkflowDocumentActive } from './useWorkflowDocumentActive';

export type SavedWorkflowContent = Pick<
	IWorkflowDb,
	'versionId' | 'nodes' | 'connections' | 'nodeGroups' | 'settings'
>;

export type WorkflowDocumentSavedContentDeps = {
	versionId: Readonly<Ref<string>>;
	activeVersion: ReturnType<typeof useWorkflowDocumentActive>['activeVersion'];
};

/** The API sends the content of the published version, but `WorkflowHistory` does not declare it. */
function hasContent(
	version: object,
): version is Pick<WorkflowVersion, 'nodes' | 'connections' | 'nodeGroups'> {
	return 'nodes' in version && 'connections' in version;
}

/**
 * Caches the workflow content as the server returned it. The editor resolves default
 * parameters, credentials and webhook IDs when it loads a workflow, so its own nodes
 * can differ from the published nodes when nobody changed them.
 */
export function useWorkflowDocumentSavedContent({
	versionId,
	activeVersion,
}: WorkflowDocumentSavedContentDeps) {
	const savedContent = shallowRef<SavedWorkflowContent | null>(null);

	function setSavedContent(workflow: SavedWorkflowContent) {
		// The editor can change the same node objects later, so keep a copy.
		savedContent.value = deepCopy({
			versionId: workflow.versionId,
			nodes: workflow.nodes,
			connections: workflow.connections,
			nodeGroups: workflow.nodeGroups,
			settings: workflow.settings,
		});
	}

	/**
	 * Whether the saved workflow has the same content as the published version. This does
	 * not mean that it is the published version: a restore saves the content as a new one.
	 */
	const isSavedContentPublished = computed(() => {
		const published = activeVersion.value;
		if (!published) return false;
		if (versionId.value === published.versionId) return true;

		const saved = savedContent.value;
		if (saved?.versionId !== versionId.value || !hasContent(published)) return false;

		// Position counts as a change, as it does when the server decides to save a new version.
		return (
			isEqual(saved.nodes, published.nodes) &&
			isEqual(saved.connections, published.connections) &&
			isEqual(saved.nodeGroups ?? [], published.nodeGroups ?? []) &&
			versionedSettingsEqual(saved.settings, published.settings)
		);
	});

	return { isSavedContentPublished, setSavedContent };
}

import type { Action, Manifest, Overlay } from './schema';
import { validateManifest } from './validate';

export interface Provenance {
	endpointId: string;
	endpointName: string;
}

export type RegistryEntry =
	| { kind: 'manifest'; data: Manifest }
	| { kind: 'overlay'; data: Overlay };

export interface RegistryLayer extends Provenance {
	priority: number;
	entries: RegistryEntry[];
}

export interface ResolvedAction {
	action: Action;
	origin: Provenance;
	/** `original`: from the base manifest. `added` or `replaced`: by an overlay. */
	change: 'original' | 'added' | 'replaced';
}

export interface RemovedItem {
	name: string;
	by: Provenance;
}

export interface ResolvedIntegration {
	/** The effective manifest after all overlays. Use it to run the integration. */
	manifest: Manifest;
	/** The layer that provided the base manifest. */
	source: Provenance;
	/** Layers that patched the manifest, in the order they were applied. */
	patchedBy: Provenance[];
	actions: ResolvedAction[];
	removedActions: RemovedItem[];
	removedMcpTools: RemovedItem[];
	mcpRemovedBy?: Provenance;
}

export interface MergeError extends Provenance {
	slug: string;
	message: string;
}

export interface MergeResult {
	integrations: ResolvedIntegration[];
	hidden: Array<{ slug: string; by: Provenance }>;
	errors: MergeError[];
}

function provenanceOf(layer: RegistryLayer): Provenance {
	return { endpointId: layer.endpointId, endpointName: layer.endpointName };
}

function fromManifest(manifest: Manifest, origin: Provenance): ResolvedIntegration {
	return {
		manifest: structuredClone(manifest),
		source: origin,
		patchedBy: [],
		actions: manifest.actions.map((action) => ({ action, origin, change: 'original' })),
		removedActions: [],
		removedMcpTools: [],
	};
}

function applyPatch(target: ResolvedIntegration, overlay: Overlay, origin: Provenance) {
	const manifest = target.manifest;
	if (overlay.title !== undefined) manifest.title = overlay.title;
	if (overlay.description !== undefined) manifest.description = overlay.description;
	if (overlay.baseUrl !== undefined) manifest.baseUrl = overlay.baseUrl;
	if (overlay.headers !== undefined) manifest.headers = { ...overlay.headers };
	if (overlay.allowedHosts !== undefined) manifest.allowedHosts = [...overlay.allowedHosts];
	if (overlay.proxy !== undefined) manifest.proxy = { ...overlay.proxy };

	if (overlay.mcp === null) {
		if (manifest.mcp) target.mcpRemovedBy = origin;
		delete manifest.mcp;
	} else if (overlay.mcp !== undefined) {
		manifest.mcp = structuredClone(overlay.mcp);
		target.mcpRemovedBy = undefined;
	}

	for (const name of overlay.removeActions ?? []) {
		const index = target.actions.findIndex((resolved) => resolved.action.name === name);
		if (index === -1) continue;
		target.actions.splice(index, 1);
		target.removedActions.push({ name, by: origin });
	}

	for (const action of overlay.addActions ?? []) {
		const index = target.actions.findIndex((resolved) => resolved.action.name === action.name);
		if (index === -1) {
			target.actions.push({ action, origin, change: 'added' });
		} else {
			target.actions[index] = { action, origin, change: 'replaced' };
		}
		target.removedActions = target.removedActions.filter((removed) => removed.name !== action.name);
	}

	if (overlay.removeMcpTools?.length && manifest.mcp) {
		manifest.mcp.exclude = [
			...new Set([...(manifest.mcp.exclude ?? []), ...overlay.removeMcpTools]),
		];
		for (const name of overlay.removeMcpTools) target.removedMcpTools.push({ name, by: origin });
	}

	manifest.actions = target.actions.map((resolved) => resolved.action);
	target.patchedBy.push(origin);
}

/**
 * Merges registry layers from the lowest to the highest priority. In a layer,
 * manifests apply before overlays. A manifest replaces a manifest with the
 * same slug from a lower layer. An overlay patches or hides it.
 */
export function mergeRegistryLayers(layers: RegistryLayer[]): MergeResult {
	const state = new Map<string, ResolvedIntegration>();
	const hidden = new Map<string, Provenance>();
	const errors: MergeError[] = [];

	const ordered = [...layers].sort((a, b) => a.priority - b.priority);

	for (const layer of ordered) {
		const origin = provenanceOf(layer);

		for (const entry of layer.entries) {
			if (entry.kind !== 'manifest') continue;
			state.set(entry.data.slug, fromManifest(entry.data, origin));
			hidden.delete(entry.data.slug);
		}

		for (const entry of layer.entries) {
			if (entry.kind !== 'overlay') continue;
			const overlay = entry.data;
			const target = state.get(overlay.slug);
			if (!target) {
				errors.push({
					...origin,
					slug: overlay.slug,
					message: 'No lower layer defines this integration',
				});
				continue;
			}
			if (overlay.mode === 'hide') {
				state.delete(overlay.slug);
				hidden.set(overlay.slug, origin);
				continue;
			}
			applyPatch(target, overlay, origin);
		}
	}

	const integrations: ResolvedIntegration[] = [];
	for (const [slug, resolved] of state) {
		const issues = validateManifest(resolved.manifest);
		if (issues.length > 0) {
			const culprit = resolved.patchedBy.at(-1) ?? resolved.source;
			errors.push({ ...culprit, slug, message: issues.join('; ') });
			continue;
		}
		integrations.push(resolved);
	}

	integrations.sort((a, b) => a.manifest.title.localeCompare(b.manifest.title));

	return {
		integrations,
		hidden: [...hidden].map(([slug, by]) => ({ slug, by })),
		errors,
	};
}

/** Tells whether an upstream MCP tool is exposed by the binding's include and exclude lists. */
export function isMcpToolExposed(binding: NonNullable<Manifest['mcp']>, name: string): boolean {
	if (binding.include && !binding.include.includes(name)) return false;
	return !binding.exclude?.includes(name);
}

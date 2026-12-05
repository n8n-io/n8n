import type { TreeBranch } from '@n8n/design-system';
import { parseSkillMarkdown } from '@/features/agents/composables/useAgentSkillImport';

export function fileTree(paths: string[]) {
	const root: TreeBranch[] = [];
	for (const path of paths) {
		let siblings = root;
		let prefix = '';
		for (const label of path.split('/')) {
			const id = prefix + label;
			let node = siblings.find((item) => item.id === id);
			if (!node) {
				node = { id, label, icon: id === path ? 'file-text' : 'folder' };
				siblings.push(node);
			}
			if (id !== path) {
				node.children ??= [];
				siblings = node.children;
			}
			prefix = `${id}/`;
		}
	}
	return root;
}

export function getCatalogDescription(source: string) {
	try {
		return parseSkillMarkdown(source).description;
	} catch {
		// Use the catalog description if the frontmatter is invalid.
		return undefined;
	}
}

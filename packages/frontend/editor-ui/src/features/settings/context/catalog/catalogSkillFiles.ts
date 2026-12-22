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

export function parseCatalogSkill(source: string) {
	try {
		return parseSkillMarkdown(source);
	} catch {
		// Keep the original file and catalog description when the frontmatter is invalid.
		return undefined;
	}
}

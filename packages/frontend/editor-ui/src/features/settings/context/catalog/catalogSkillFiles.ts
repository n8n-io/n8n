import type { TreeBranch } from '@n8n/design-system';
import { parseSkillMarkdown } from '@/features/agents/composables/useAgentSkillImport';
import type { SkillCatalogEntry } from './skillCatalog';

export async function readCatalogFile(entry: SkillCatalogEntry, path: string) {
	const [, owner, repo] = new URL(entry.url).pathname.split('/');
	const file = `${entry.location}/${path}`.split('/').map(encodeURIComponent).join('/');
	const response = await fetch(
		`https://raw.githubusercontent.com/${owner}/${repo}/${entry.reviewedRevision}/${file}`,
		{ credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000) },
	);
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	return await response.text();
}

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

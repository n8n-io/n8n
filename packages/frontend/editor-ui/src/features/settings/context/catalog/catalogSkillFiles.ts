import MarkdownIt from 'markdown-it';
import { agentSkillReferencePathSchema } from '@n8n/api-types';
import type { TreeBranch } from '@n8n/design-system';
import { parseSkillMarkdown } from '@/features/agents/composables/useAgentSkillImport';
import type { SkillCatalogEntry } from './skillCatalog';

const markdown = new MarkdownIt();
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

function fileTree(paths: string[]) {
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

export function parseCatalogFile(source: string) {
	let description: string | undefined;
	let instructions = source;
	try {
		({ description, instructions } = parseSkillMarkdown(source));
	} catch {
		// Keep the source readable if its frontmatter is invalid.
	}
	const references = new Set<string>();
	for (const block of markdown.parse(instructions, {})) {
		for (const token of block.children ?? []) {
			const target =
				token.type === 'link_open'
					? markdown.normalizeLinkText((token.attrGet('href') ?? '').split('#')[0])
					: token.type === 'code_inline'
						? token.content
						: '';
			const path = target.replace(/^\.\//, '');
			if (path.startsWith('references/') && agentSkillReferencePathSchema.safeParse(path).success) {
				references.add(path);
			}
		}
	}
	return {
		description,
		references,
		tree: fileTree(['SKILL.md', ...Array.from(references).sort()]),
	};
}

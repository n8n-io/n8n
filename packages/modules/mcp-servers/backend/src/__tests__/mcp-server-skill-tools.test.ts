import type { SkillExtensionEntry } from '../ports/skill.port';
import {
	declaresSkillsExtension,
	readSkillArguments,
	SKILLS_EXTENSION_ID,
	toSkillFileText,
	toSkillList,
} from '../utils/mcp-server-skill-tools';

const META_KEY = 'io.modelcontextprotocol/clientCapabilities';

describe('declaresSkillsExtension', () => {
	it.each([
		['no envelope', undefined, false],
		['a string envelope', 'meta', false],
		['an envelope without client capabilities (2025 request)', {}, false],
		['client capabilities that are not an object', { [META_KEY]: 'x' }, false],
		['client capabilities without extensions', { [META_KEY]: {} }, false],
		['extensions that are not an object', { [META_KEY]: { extensions: [] } }, false],
		[
			'other extensions only',
			{ [META_KEY]: { extensions: { 'io.modelcontextprotocol/tasks': {} } } },
			false,
		],
		['the skills extension', { [META_KEY]: { extensions: { [SKILLS_EXTENSION_ID]: {} } } }, true],
		[
			'the skills extension with other extensions',
			{
				[META_KEY]: {
					extensions: { 'io.modelcontextprotocol/tasks': {}, [SKILLS_EXTENSION_ID]: {} },
				},
			},
			true,
		],
	])('%s → %s', (_case, envelope, expected) => {
		expect(declaresSkillsExtension(envelope)).toBe(expected);
	});
});

describe('readSkillArguments', () => {
	it.each([
		[{ uri: 'skill://brand-voice/SKILL.md' }, true],
		[{ uri: '' }, false],
		[{}, false],
		[{ uri: 1 }, false],
	])('%j → valid: %s', (args, valid) => {
		expect(readSkillArguments.safeParse(args).success).toBe(valid);
	});
});

function entry(name: string, resourceUris: string[]): SkillExtensionEntry {
	const uri = `skill://${name}/SKILL.md`;
	return {
		uri,
		frontmatter: { name, description: `${name} description` },
		digest: 'digest',
		resources: resourceUris.map((resourceUri) => ({ uri: resourceUri, digest: 'd', size: 1 })),
	};
}

describe('toSkillList', () => {
	it.each([
		['no skills', [], []],
		[
			'a skill with only SKILL.md, which is not listed as a file',
			[entry('a', ['skill://a/SKILL.md'])],
			[{ name: 'a', description: 'a description', uri: 'skill://a/SKILL.md', files: [] }],
		],
		[
			'a skill with reference files, in their order',
			[entry('b', ['skill://b/SKILL.md', 'skill://b/references/x.md', 'skill://b/y.png'])],
			[
				{
					name: 'b',
					description: 'b description',
					uri: 'skill://b/SKILL.md',
					files: ['skill://b/references/x.md', 'skill://b/y.png'],
				},
			],
		],
	])('%s', (_case, entries, skills) => {
		expect(toSkillList(entries)).toEqual({ skills });
	});
});

describe('toSkillFileText', () => {
	it.each([
		[
			'a text file gives its text',
			{ uri: 'skill://a/SKILL.md', mimeType: 'text/markdown', text: '# A' },
			'# A',
		],
		[
			'an empty text file gives empty text',
			{ uri: 'skill://a/x.md', mimeType: 'text/markdown', text: '' },
			'',
		],
		[
			'a binary file says that the tool reads only text',
			{ uri: 'skill://a/logo.png', mimeType: 'image/png', blob: 'AAAA' },
			'The file skill://a/logo.png is binary (image/png). This tool reads only text files.',
		],
	])('%s', (_case, contents, expected) => {
		expect(toSkillFileText(contents)).toBe(expected);
	});
});

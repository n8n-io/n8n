import type { McpServerChangeset, McpServerChangesetCapability } from '@n8n/api-types';

import { suggestVersionDescription, suggestVersionName } from './publish-summary';

let keyCounter = 0;

function capability(
	change: McpServerChangesetCapability['change'],
	name: string,
	previousName: string | null = null,
): McpServerChangesetCapability {
	keyCounter++;
	return {
		key: `0190a8d6-4a2e-7000-8000-${String(keyCounter).padStart(12, '0')}`,
		kind: 'workflow',
		name,
		previousName,
		change,
	};
}

const added = (name: string) => capability('added', name);
const removed = (name: string) => capability('removed', name, name);
const changed = (name: string, previousName: string = name) =>
	capability('changed', name, previousName);

function changeset(overrides: Partial<McpServerChangeset> = {}): McpServerChangeset {
	return {
		draftVersionId: '0198a7a4-0000-7000-8000-00000000d1af',
		publishedVersionNumber: 3,
		name: { published: 'Marketing tools', draft: 'Marketing tools' },
		slug: { published: 'marketing-tools', draft: 'marketing-tools' },
		description: { published: 'Tools for marketing', draft: 'Tools for marketing' },
		capabilities: [],
		blockers: [],
		...overrides,
	};
}

const firstPublish = (capabilities: McpServerChangesetCapability[]) =>
	changeset({
		publishedVersionNumber: null,
		name: { published: null, draft: 'Marketing tools' },
		slug: { published: null, draft: 'marketing-tools' },
		description: { published: null, draft: 'Tools for marketing' },
		capabilities,
	});

describe('suggestVersionName', () => {
	it.each<[string, McpServerChangeset, string]>([
		[
			'one added capability',
			changeset({ capabilities: [added('post_to_slack')] }),
			'Add post_to_slack',
		],
		[
			'two added capabilities',
			changeset({ capabilities: [added('post_to_slack'), added('brand_voice')] }),
			'Add post_to_slack and brand_voice',
		],
		[
			'three added capabilities',
			changeset({ capabilities: [added('post_to_slack'), added('brand_voice'), added('seo')] }),
			'Add post_to_slack and 2 more',
		],
		[
			'one removed capability',
			changeset({ capabilities: [removed('old_tool')] }),
			'Remove old_tool',
		],
		[
			'one changed capability',
			changeset({ capabilities: [changed('get_leads')] }),
			'Change get_leads',
		],
		[
			'more removed than added capabilities',
			changeset({ capabilities: [added('a'), removed('b'), removed('c')] }),
			'Remove b and c',
		],
		[
			'more changed than added capabilities',
			changeset({ capabilities: [added('a'), changed('b'), changed('c')] }),
			'Change b and c',
		],
		[
			'a tie between added and removed capabilities',
			changeset({ capabilities: [removed('b'), added('a')] }),
			'Add a',
		],
		[
			'a tie between removed and changed capabilities',
			changeset({ capabilities: [changed('c'), removed('b')] }),
			'Remove b',
		],
		[
			'a capability change and a URL change',
			changeset({
				capabilities: [added('a')],
				slug: { published: 'old-url', draft: 'new-url' },
			}),
			'Add a',
		],
		[
			'only a URL change',
			changeset({ slug: { published: 'old-url', draft: 'new-url' } }),
			'Change URL to /new-url',
		],
		[
			'a URL change and a server name change',
			changeset({
				name: { published: 'Old', draft: 'New' },
				slug: { published: 'old', draft: 'new' },
			}),
			'Change URL to /new',
		],
		[
			'only a server name change',
			changeset({ name: { published: 'Old', draft: 'Sales tools' } }),
			'Rename server to Sales tools',
		],
		[
			'only a server description change',
			changeset({ description: { published: 'Old', draft: 'New' } }),
			'Change server description',
		],
		['no change', changeset(), 'Update server'],
		['a first publish with capabilities', firstPublish([added('a'), added('b')]), 'Add a and b'],
		['a first publish with no capabilities', firstPublish([]), 'First version'],
	])('names %s', (_case, input, expected) => {
		expect(suggestVersionName(input)).toBe(expected);
	});

	it('keeps the name within 128 characters', () => {
		const long = 'x'.repeat(200);

		expect(suggestVersionName(changeset({ capabilities: [added(long)] }))).toHaveLength(128);
	});
});

describe('suggestVersionDescription', () => {
	it.each<[string, McpServerChangeset, string]>([
		[
			'each type of capability change on one line',
			changeset({
				capabilities: [added('a'), removed('d'), changed('c'), added('b')],
			}),
			'Added: a, b\nChanged: c\nRemoved: d',
		],
		[
			'a renamed capability with its old name',
			changeset({ capabilities: [changed('get_leads', 'list_leads')] }),
			'Changed: get_leads (was list_leads)',
		],
		[
			'a URL change with the sign-in note',
			changeset({ slug: { published: 'old-url', draft: 'new-url' } }),
			'URL: /old-url → /new-url. Connected people must sign in again.',
		],
		[
			'a server name change',
			changeset({ name: { published: 'Old', draft: 'New' } }),
			'Server name: Old → New',
		],
		[
			'a server description change',
			changeset({ description: { published: 'Old', draft: 'New' } }),
			'Server description changed.',
		],
		[
			'capability and server changes together',
			changeset({
				capabilities: [added('a')],
				name: { published: 'Old', draft: 'New' },
				slug: { published: 'old', draft: 'new' },
			}),
			'Added: a\nServer name: Old → New\nURL: /old → /new. Connected people must sign in again.',
		],
		['no change', changeset(), ''],
		[
			'a first publish as a list of all capabilities',
			firstPublish([added('a'), added('b'), added('c')]),
			'Added: a, b, c',
		],
		['a first publish with no capabilities', firstPublish([]), ''],
	])('describes %s', (_case, input, expected) => {
		expect(suggestVersionDescription(input)).toBe(expected);
	});

	it('keeps the description within 2000 characters', () => {
		const capabilities = Array.from({ length: 100 }, (_, index) =>
			added(`${'x'.repeat(30)}_${index}`),
		);

		expect(suggestVersionDescription(changeset({ capabilities }))).toHaveLength(2000);
	});
});

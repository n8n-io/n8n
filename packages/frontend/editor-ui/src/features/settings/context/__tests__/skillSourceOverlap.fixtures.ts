import type { SkillSourceListItem } from '@n8n/api-types';

/** Shared connected child-folder sources and overlapping parent/root cases for CONTEXT-598 tests. */
export const CHILD_LIFECYCLE_SOURCE = {
	id: '01950000-0000-7000-8000-000000000001',
	type: 'github',
	label: 'n8n-io/skills / skills/n8n-workflow-lifecycle-official',
	ref: 'main',
	path: 'skills/n8n-workflow-lifecycle-official',
	webUrl: 'https://github.com/n8n-io/skills/tree/main/skills/n8n-workflow-lifecycle-official',
	projectId: null,
	projectName: null,
	projectType: null,
	projectIcon: null,
	skillCount: 1,
	updatesAvailable: 0,
	newSkillsAvailable: 0,
	updatesBlocked: 0,
	health: 'connected',
	lastCheckedAt: null,
	missingSkills: [],
	canReplaceCredential: false,
	canReview: true,
	canImport: true,
	canMove: true,
	canDelete: true,
} satisfies SkillSourceListItem;

export const CHILD_CONFIG_SOURCE = {
	...CHILD_LIFECYCLE_SOURCE,
	id: '01950000-0000-7000-8000-000000000002',
	label: 'n8n-io/skills / skills/n8n-node-configuration-official',
	path: 'skills/n8n-node-configuration-official',
	webUrl: 'https://github.com/n8n-io/skills/tree/main/skills/n8n-node-configuration-official',
} satisfies SkillSourceListItem;

export const OVERLAPPING_SOURCE_CASES = [
	{
		kind: 'parent folder',
		url: 'https://github.com/n8n-io/skills/tree/main/skills',
		label: 'n8n-io/skills / skills',
		path: 'skills',
		unconnectedClaim: 'n8n-io/skills / skills · main is already connected',
	},
	{
		kind: 'repository root',
		url: 'https://github.com/n8n-io/skills',
		label: 'n8n-io/skills',
		path: '',
		unconnectedClaim: 'n8n-io/skills · main is already connected',
	},
] as const;

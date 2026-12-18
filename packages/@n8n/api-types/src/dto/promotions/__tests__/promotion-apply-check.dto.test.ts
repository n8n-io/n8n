import { serializedProjectSchema } from '../../packages/project.schema';
import {
	promotionApplyCheckSchema,
	promotionBindingConflictSchema,
	promotionDependencyWarningSchema,
	promotionMissingDependencySchema,
} from '../promotion-apply-check.dto';

const consumers = [
	{ project: { id: 'project1', name: 'Orders' }, workflows: [{ id: 'workflow1', name: 'Sync' }] },
];

describe('promotionMissingDependencySchema', () => {
	const credential = {
		kind: 'credential',
		id: 'credential1',
		name: 'CRM key',
		credentialType: 'httpHeaderAuth',
		group: 'other-project',
		reason: 'not-on-branch',
		accessible: true,
		blocking: false,
		consumers,
	};

	it('accepts a credential entry', () => {
		expect(promotionMissingDependencySchema.parse(credential)).toEqual(credential);
	});

	it('accepts a variable entry, which has no id and no credential type', () => {
		const variable = {
			kind: 'variable',
			name: 'region',
			group: 'needs-action',
			reason: 'not-on-instance',
			accessible: true,
			blocking: true,
			consumers,
		};

		expect(promotionMissingDependencySchema.parse(variable)).toEqual(variable);
	});

	it.each([
		['kind', 'dataTable'],
		['group', 'shared'],
		['reason', 'deleted'],
	])('rejects an unknown %s', (field, value) => {
		expect(
			promotionMissingDependencySchema.safeParse({ ...credential, [field]: value }).success,
		).toBe(false);
	});

	it.each(['name', 'group', 'reason', 'accessible', 'blocking', 'consumers'])(
		'requires %s',
		(field) => {
			const { [field]: _omitted, ...entry } = credential as Record<string, unknown>;

			expect(promotionMissingDependencySchema.safeParse(entry).success).toBe(false);
		},
	);

	it.each([
		['variable', { kind: 'variable', id: undefined, credentialType: undefined }],
		['workflow', { kind: 'workflow', credentialType: undefined }],
	])('requires a workflow that uses a %s dependency', (_kind, overrides) => {
		expect(
			promotionMissingDependencySchema.safeParse({ ...credential, ...overrides, consumers: [] })
				.success,
		).toBe(false);
	});

	it('accepts a credential that no workflow uses', () => {
		const selected = { ...credential, consumers: [] };

		expect(promotionMissingDependencySchema.parse(selected)).toEqual(selected);
	});

	it('accepts an entry that names the project of the dependency', () => {
		const withProject = { ...credential, project: { id: 'project2', name: 'Billing' } };

		expect(promotionMissingDependencySchema.parse(withProject)).toEqual(withProject);
	});

	it.each([
		['an id', { name: 'Billing' }],
		['a name', { id: 'project2' }],
	])('rejects a project without %s', (_case, project) => {
		expect(promotionMissingDependencySchema.safeParse({ ...credential, project }).success).toBe(
			false,
		);
	});

	it('removes other fields of the project', () => {
		const project = { id: 'project2', name: 'Billing' };
		const withType = { ...credential, project: { ...project, type: 'team' } };

		expect(promotionMissingDependencySchema.parse(withType)).toEqual({ ...credential, project });
	});

	it('removes a field that names the owner project', () => {
		const withOwner = { ...credential, ownerProject: { id: 'project2', name: 'Billing' } };

		expect(promotionMissingDependencySchema.parse(withOwner)).toEqual(credential);
	});

	describe('condition', () => {
		const workflow = {
			kind: 'workflow',
			id: 'workflow2',
			name: 'Notify',
			group: 'needs-action',
			reason: 'not-on-instance',
			accessible: true,
			blocking: false,
			consumers,
		};

		it.each(['target-selected', 'target-not-selected'])(
			'accepts the condition `%s`',
			(condition) => {
				const entry = { ...workflow, condition };

				expect(promotionMissingDependencySchema.parse(entry)).toEqual(entry);
			},
		);

		it('accepts an entry without a condition, and adds none', () => {
			expect(promotionMissingDependencySchema.parse(workflow)).toEqual(workflow);
			expect(promotionMissingDependencySchema.parse(workflow)).not.toHaveProperty('condition');
		});

		it.each(['selected', '', null, true])('rejects the condition %j', (condition) => {
			expect(promotionMissingDependencySchema.safeParse({ ...workflow, condition }).success).toBe(
				false,
			);
		});

		it('accepts the reason `not-on-branch` for an Apply entry outside the access', () => {
			const entry = {
				...workflow,
				group: 'outside-access',
				reason: 'not-on-branch',
				accessible: false,
			};

			expect(promotionMissingDependencySchema.parse(entry)).toEqual(entry);
		});
	});
});

describe('promotionDependencyWarningSchema', () => {
	const warning = {
		kind: 'workflow',
		code: 'missing-on-source',
		id: 'workflow2',
		name: 'Notify',
		consumers,
	};

	it('accepts a warning about a workflow', () => {
		expect(promotionDependencyWarningSchema.parse(warning)).toEqual(warning);
	});

	it('accepts a warning about a variable, which has no id', () => {
		const { id: _id, ...variable } = { ...warning, kind: 'variable', name: 'region' };

		expect(promotionDependencyWarningSchema.parse(variable)).toEqual(variable);
	});

	it.each([
		['kind', 'tag'],
		['code', 'variable-shadowed'],
	])('rejects an unknown %s', (field, value) => {
		expect(promotionDependencyWarningSchema.safeParse({ ...warning, [field]: value }).success).toBe(
			false,
		);
	});
});

describe('promotionApplyCheckSchema', () => {
	const check = {
		missingProjects: [],
		missingBindings: [],
		accessRequirements: [],
		conflicts: [],
		warnings: [],
		missingDependencies: [],
	};
	const outsideAccess = {
		kind: 'credential',
		id: 'credential1',
		name: 'CRM key',
		credentialType: 'httpHeaderAuth',
		group: 'outside-access',
		reason: 'not-on-instance',
		accessible: false,
		blocking: true,
		consumers,
	};

	it('keeps the icon color from the package when reporting a missing project', () => {
		const project = {
			id: 'project1',
			name: 'Orders',
			icon: { type: 'icon', value: 'folder', color: 'primary' },
		};
		const missingProjects = [serializedProjectSchema.parse(project)];

		const result = promotionApplyCheckSchema.parse({ ...check, missingProjects });

		expect(result.missingProjects).toEqual([project]);
	});

	it('accepts a check whose only entry is a missing dependency', () => {
		const withDependency = { ...check, missingDependencies: [outsideAccess] };

		expect(promotionApplyCheckSchema.parse(withDependency)).toEqual(withDependency);
	});

	it('requires the list of missing dependencies', () => {
		const { missingDependencies: _omitted, ...withoutList } = check;

		expect(promotionApplyCheckSchema.safeParse(withoutList).success).toBe(false);
	});

	it.each(['archived', 'caller-policy', 'not-shared', 'type-mismatch'])(
		'accepts the Apply reason %s',
		(reason) => {
			const entry = { ...outsideAccess, group: 'needs-action', accessible: true, reason };

			expect(promotionApplyCheckSchema.parse({ ...check, missingDependencies: [entry] })).toEqual({
				...check,
				missingDependencies: [entry],
			});
		},
	);

	it('rejects an entry of the list that is not a missing dependency', () => {
		const { group: _omitted, ...withoutGroup } = outsideAccess;

		expect(
			promotionApplyCheckSchema.safeParse({ ...check, missingDependencies: [withoutGroup] })
				.success,
		).toBe(false);
	});
});

describe('promotionBindingConflictSchema', () => {
	const credentialConflict = {
		kind: 'credential',
		sourceId: 'credential1',
		name: 'CRM key',
		expectedTypes: ['httpHeaderAuth'],
		referenceFiles: ['workflow.json'],
		consumers,
	};

	it('accepts a credential conflict that the check still reports', () => {
		const conflict = { ...credentialConflict, code: 'unknown-type' };

		expect(promotionBindingConflictSchema.parse(conflict)).toEqual(conflict);
	});

	it('rejects the code of a credential without an owner, which is a missing dependency now', () => {
		expect(
			promotionBindingConflictSchema.safeParse({ ...credentialConflict, code: 'unknown-owner' })
				.success,
		).toBe(false);
	});
});

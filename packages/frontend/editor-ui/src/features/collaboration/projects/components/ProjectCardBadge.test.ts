import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileString } from 'sass-embedded';
import { createComponentRenderer } from '@/__tests__/render';
import ProjectCardBadge from './ProjectCardBadge.vue';
import type { CredentialsResource, WorkflowResource } from '@/Interface';
import type { Project, ProjectSharingData } from '@/features/collaboration/projects/projects.types';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import { ResourceType } from '../projects.utils';
import { truncate } from '@n8n/utils/string/truncate';

interface CssRule {
	selectors: string[];
	declarations: Record<string, string>;
}

const projectCardBadgeSource = readFileSync(
	join(
		process.cwd(),
		'src',
		'features',
		'collaboration',
		'projects',
		'components',
		'ProjectCardBadge.vue',
	),
	'utf8',
);

function compileComponentStyles(sfcSource: string): CssRule[] {
	const styleBlocks = [...sfcSource.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map(
		(match) => match[1],
	);
	const compiledCss = styleBlocks
		.map((block) => compileString(block).css)
		.join('\n')
		.replace(/\/\*[\s\S]*?\*\//g, '');

	const rules: CssRule[] = [];
	const rulePattern = /([^{}@]+)\{([^{}]*)\}/g;
	for (const match of compiledCss.matchAll(rulePattern)) {
		const selectors = match[1]
			.split(',')
			.map((selector) => selector.trim())
			.filter(Boolean);
		const declarations: Record<string, string> = {};
		for (const decl of match[2].split(';')) {
			const colonIndex = decl.indexOf(':');
			if (colonIndex === -1) continue;
			const property = decl.slice(0, colonIndex).trim().toLowerCase();
			const value = decl.slice(colonIndex + 1).trim();
			if (property && value) {
				declarations[property] = value;
			}
		}
		if (selectors.length > 0) {
			rules.push({ selectors, declarations });
		}
	}
	return rules;
}

function getDeclarationsForClassName(
	className: string,
	rules: CssRule[],
	visited = new Set<string>(),
): Record<string, string> {
	if (visited.has(className)) return {};
	visited.add(className);

	const result: Record<string, string> = {};
	for (const rule of rules) {
		if (!rule.selectors.includes(`.${className}`)) continue;
		if (rule.declarations.composes) {
			const composedNames = rule.declarations.composes
				.split(/\s+from\s+/)[0]
				.trim()
				.split(/\s+/)
				.filter(Boolean);
			for (const composed of composedNames) {
				Object.assign(result, getDeclarationsForClassName(composed, rules, visited));
			}
		}
		Object.assign(result, rule.declarations);
	}
	return result;
}

function getEffectiveDeclarations(element: Element, rules: CssRule[]): Record<string, string> {
	const result: Record<string, string> = {};
	for (const rule of rules) {
		const matchesElement = rule.selectors.some((selector) => {
			if (selector.includes(':')) return false;
			try {
				return element.matches(selector);
			} catch {
				return false;
			}
		});
		if (!matchesElement) continue;
		if (rule.declarations.composes) {
			const composedNames = rule.declarations.composes
				.split(/\s+from\s+/)[0]
				.trim()
				.split(/\s+/)
				.filter(Boolean);
			for (const composed of composedNames) {
				Object.assign(result, getDeclarationsForClassName(composed, rules));
			}
		}
		Object.assign(result, rule.declarations);
	}

	const inlineStyle = element.getAttribute('style');
	if (inlineStyle) {
		for (const decl of inlineStyle.split(';')) {
			const colonIndex = decl.indexOf(':');
			if (colonIndex === -1) continue;
			const property = decl.slice(0, colonIndex).trim().toLowerCase();
			const value = decl.slice(colonIndex + 1).trim();
			if (property && value) {
				result[property] = value;
			}
		}
	}
	return result;
}

function isVisibleBorderValue(value: string | undefined): boolean {
	if (!value) return false;
	const normalized = value.trim().toLowerCase();
	return normalized !== 'none' && normalized !== '0' && normalized !== '0px';
}

function getStandaloneLeftBorder(element: Element, rules: CssRule[]): string | null {
	const target = element.closest('.n8n-badge') ?? element;
	const declarations = getEffectiveDeclarations(target, rules);
	if (isVisibleBorderValue(declarations.border)) {
		return null;
	}
	if (isVisibleBorderValue(declarations['border-left'])) {
		return declarations['border-left'];
	}
	if (isVisibleBorderValue(declarations['border-inline-start'])) {
		return declarations['border-inline-start'];
	}
	return null;
}

const renderComponent = createComponentRenderer(ProjectCardBadge, {
	global: {
		stubs: {
			RouterLink: {
				template: '<div><slot /></div>',
			},
		},
	},
});

describe('ProjectCardBadge', () => {
	it('shows a border by default and can suppress it with breadcrumbs', async function testBadgeBorder() {
		const { getByTestId, rerender } = renderComponent({
			props: {
				resource: {} as WorkflowResource,
				resourceType: ResourceType.Workflow,
				resourceTypeLabel: 'workflow',
				personalProject: null,
			},
			slots: {
				default: '<span data-test-id="breadcrumbs">Folder / Workflow</span>',
			},
		});

		const badge = getByTestId('card-badge');
		expect(badge).toHaveClass('n8n-badge', 'outline');
		expect(badge).toContainElement(getByTestId('breadcrumbs'));

		await rerender({ showBadgeBorder: false });

		expect(badge).toHaveClass('ghost');
		expect(badge).not.toHaveClass('outline');
		expect(getByTestId('breadcrumbs')).toBeVisible();

		await rerender({ showBadgeBorder: true });

		expect(badge).toHaveClass('outline');
		expect(badge).not.toHaveClass('ghost');
	});

	it('should show "Personal" badge if there is no homeProject', () => {
		const { getByText } = renderComponent({
			props: {
				resource: {} as WorkflowResource,
				personalProject: {} as Project,
			},
		});

		expect(getByText('Personal')).toBeVisible();
	});

	it('should show "Personal" badge if homeProject ID equals personalProject ID', () => {
		const { getByText } = renderComponent({
			props: {
				resource: {
					homeProject: {
						id: '1',
						name: 'John',
					},
				} as WorkflowResource,
				resourceType: ResourceType.Workflow,
				personalProject: {
					id: '1',
				} as Project,
			},
		});

		expect(getByText('Personal')).toBeVisible();
	});

	it('should show shared with count', () => {
		const { getByText } = renderComponent({
			props: {
				resource: {
					sharedWithProjects: [{}, {}, {}],
					homeProject: {
						id: '1',
						name: 'John',
					},
				} as WorkflowResource,
				resourceType: ResourceType.Workflow,
				personalProject: {
					id: '1',
				} as Project,
			},
		});

		expect(getByText('+3')).toBeVisible();
	});

	test.each([
		['First Last <email@domain.com>', 'First Last'],
		['First Last Third <email@domain.com>', 'First Last Third'],
		['First Last Third Fourth <email@domain.com>', 'First Last Third Fourth'],
		['<email@domain.com>', 'email@domain.com'],
		[' <email@domain.com>', 'email@domain.com'],
		['My project', 'My project'],
		['MyProject', 'MyProject'],
	])('should show the correct owner badge for project name: "%s"', (name, result) => {
		const { getByText } = renderComponent({
			props: {
				resource: {
					homeProject: {
						id: '1',
						name,
					},
				} as WorkflowResource,
				resourceType: ResourceType.Workflow,
				personalProject: {
					id: '2',
				} as Project,
			},
		});
		expect(getByText(truncate(result, 20))).toBeVisible();
	});

	describe('global badge', () => {
		it('should show global badge when global prop is true', () => {
			const { getByTestId } = renderComponent({
				props: {
					resource: {
						homeProject: {
							id: '1',
							name: 'Test Project',
						},
					} as WorkflowResource,
					resourceType: ResourceType.Credential,
					resourceTypeLabel: 'credential',
					personalProject: {
						id: '1',
					} as Project,
					global: true,
				},
			});

			const globalBadge = getByTestId('credential-global-badge');
			expect(globalBadge).toBeVisible();
			expect(globalBadge).toHaveTextContent('Global');
		});

		it('should not show global badge when global prop is false', () => {
			const { queryByTestId } = renderComponent({
				props: {
					resource: {
						homeProject: {
							id: '1',
							name: 'Test Project',
						},
					} as WorkflowResource,
					resourceType: ResourceType.Credential,
					resourceTypeLabel: 'credential',
					personalProject: {
						id: '1',
					} as Project,
					global: false,
				},
			});

			expect(queryByTestId('credential-global-badge')).not.toBeInTheDocument();
		});

		it('should not show global badge when global prop is undefined', () => {
			const { queryByTestId } = renderComponent({
				props: {
					resource: {
						homeProject: {
							id: '1',
							name: 'Test Project',
						},
					} as WorkflowResource,
					resourceType: ResourceType.Credential,
					resourceTypeLabel: 'credential',
					personalProject: {
						id: '1',
					} as Project,
				},
			});

			expect(queryByTestId('credential-global-badge')).not.toBeInTheDocument();
		});

		it('should show both project badge and global badge together', () => {
			const { getByTestId, getByText } = renderComponent({
				props: {
					resource: {
						homeProject: {
							id: '1',
							name: 'Test Project',
						},
					} as WorkflowResource,
					resourceType: ResourceType.Credential,
					resourceTypeLabel: 'credential',
					personalProject: {
						id: '2',
					} as Project,
					global: true,
				},
			});

			// Project badge should be visible
			expect(getByTestId('card-badge')).toBeVisible();
			expect(getByText('Test Project')).toBeVisible();

			// Global badge should also be visible
			const globalBadge = getByTestId('credential-global-badge');
			expect(globalBadge).toBeVisible();
			expect(globalBadge).toHaveTextContent('Global');
		});
	});

	// IAM-1974: Regression from PR #37010 removing the outer border from .wrapper while
	// leaving border-left on .count-badge (and .global-badge via composes), which renders
	// a stray vertical line next to the rounded project badge in the credentials list.
	describe('shared credential badge border (IAM-1974)', () => {
		const styleRules = compileComponentStyles(projectCardBadgeSource);

		const createProjectSharingData = (id: string, name: string): ProjectSharingData => ({
			id,
			name,
			icon: null,
			type: ProjectTypes.Personal,
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-01T00:00:00.000Z',
		});

		const createCredentialResource = (
			overrides: Partial<CredentialsResource>,
		): CredentialsResource => ({
			id: 'cred-1',
			name: 'Test Credential',
			resourceType: 'credential',
			type: 'oAuth2Api',
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-01T00:00:00.000Z',
			readOnly: false,
			needsSetup: false,
			...overrides,
		});

		it('renders only the project badge for an unshared credential', () => {
			const { getByTestId, queryByTestId, queryByText } = renderComponent({
				props: {
					resource: createCredentialResource({
						homeProject: createProjectSharingData('1', 'John'),
						sharedWithProjects: [],
					}),
					resourceType: ResourceType.Credential,
					resourceTypeLabel: 'credential',
					personalProject: {
						id: '1',
					} as Project,
					showBadgeBorder: false,
				},
			});

			expect(getByTestId('card-badge')).toBeVisible();
			expect(queryByTestId('credential-global-badge')).not.toBeInTheDocument();
			expect(queryByTestId('card-count-badge')).not.toBeInTheDocument();
			expect(queryByText(/^\+\d+$/)).not.toBeInTheDocument();
		});

		it('does not render a stray vertical left border on the share count when wrapper has no outer border', () => {
			const { container, getByTestId, getByText } = renderComponent({
				props: {
					resource: createCredentialResource({
						homeProject: createProjectSharingData('1', 'John'),
						sharedWithProjects: [createProjectSharingData('2', 'Other Project')],
					}),
					resourceType: ResourceType.Credential,
					resourceTypeLabel: 'credential',
					personalProject: {
						id: '1',
					} as Project,
					showBadgeBorder: false,
				},
			});

			const wrapper = container.firstElementChild;
			expect(wrapper).not.toBeNull();
			expect(getByTestId('card-badge')).toBeVisible();

			const countBadge = getByTestId('card-count-badge');
			expect(countBadge).toBeVisible();
			expect(countBadge).toHaveClass('n8n-badge', 'outline');
			expect(countBadge).not.toHaveAttribute('theme');
			expect(countBadge).not.toHaveAttribute('bold');
			expect(getByText('+1')).toBeVisible();

			const wrapperHasBorder =
				wrapper !== null &&
				isVisibleBorderValue(getEffectiveDeclarations(wrapper, styleRules).border);
			if (!wrapperHasBorder) {
				expect(getStandaloneLeftBorder(countBadge, styleRules)).toBeNull();
			}
		});

		it('does not render stray vertical left borders on global and share count badges when wrapper has no outer border', () => {
			const { container, getByTestId, getByText } = renderComponent({
				props: {
					resource: createCredentialResource({
						homeProject: createProjectSharingData('1', 'Admin User'),
						sharedWithProjects: [
							createProjectSharingData('2', 'Project A'),
							createProjectSharingData('3', 'Project B'),
							createProjectSharingData('4', 'Project C'),
						],
					}),
					resourceType: ResourceType.Credential,
					resourceTypeLabel: 'credential',
					personalProject: {
						id: '99',
					} as Project,
					showBadgeBorder: false,
					global: true,
				},
			});

			const wrapper = container.firstElementChild;
			expect(wrapper).not.toBeNull();

			const globalBadge = getByTestId('credential-global-badge');
			const countBadge = getByTestId('card-count-badge');
			expect(globalBadge).toBeVisible();
			expect(globalBadge).toHaveClass('n8n-badge', 'outline');
			expect(globalBadge).not.toHaveAttribute('theme');
			expect(globalBadge).not.toHaveAttribute('bold');
			expect(countBadge).toBeVisible();
			expect(countBadge).toHaveClass('n8n-badge', 'outline');
			expect(getByText('+3')).toBeVisible();

			const wrapperHasBorder =
				wrapper !== null &&
				isVisibleBorderValue(getEffectiveDeclarations(wrapper, styleRules).border);
			if (!wrapperHasBorder) {
				expect(getStandaloneLeftBorder(globalBadge, styleRules)).toBeNull();
				expect(getStandaloneLeftBorder(countBadge, styleRules)).toBeNull();
			}
		});
	});
});

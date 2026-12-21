import { mockedStore } from '@/__tests__/utils';
import { usePostHog } from '@/app/stores/posthog.store';
import { createComponentRenderer } from '@/__tests__/render';
import userEvent from '@testing-library/user-event';
import { within, waitFor } from '@testing-library/vue';
import { reactive } from 'vue';
import { mock } from 'vitest-mock-extended';
import { createTestingPinia } from '@pinia/testing';
import { SKILLS_DISCOVER_FLAG, SKILL_CATALOG, type SkillSourceListItem } from '@n8n/api-types';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

const track = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

const query = reactive<Record<string, string | undefined>>({});
vi.mock('vue-router', () => ({
	useRoute: () => ({ query }),
	useRouter: () => ({
		push: ({ query: next }: { query: typeof query }) => Object.assign(query, next),
		resolve: ({ query }: { query: Record<string, string> }) => ({
			href: '?' + new URLSearchParams(query).toString(),
		}),
	}),
}));
vi.mock('./SkillCatalogDetail.vue', () => ({
	__esModule: true,
	default: {
		props: ['entry'],
		template: '<div data-test-id="skill-catalog-detail">{{ entry.id }}</div>',
	},
}));
beforeEach(() => {
	track.mockReset();
	createTestingPinia();
	mockedStore(usePostHog).getVariant.mockImplementation((flag) =>
		flag === SKILLS_DISCOVER_FLAG ? 'variant' : undefined,
	);
	for (const key of Object.keys(query)) delete query[key];
});

import SkillCatalog from './SkillCatalog.vue';

const renderCatalog = createComponentRenderer(SkillCatalog, {
	props: { projectId: null, canAdd: true },
});

describe('SkillCatalog', () => {
	it('combines the purpose filter and search and explains empty results', async () => {
		const view = renderCatalog();
		const official = within(view.getByRole('region', { name: 'From n8n' }));
		const community = within(view.getByRole('region', { name: 'Community skills' }));
		expect(official.getAllByText('Troubleshoot and optimize').at(-1)).toAppearBefore(
			official.getAllByText('Build agents')[0],
		);
		const repository = community.getByRole('link', { name: 'juliusbrussee/caveman' });
		expect(repository).toHaveAttribute('href', 'https://github.com/juliusbrussee/caveman');
		expect(repository).toHaveAttribute('target', '_blank');
		expect(repository.parentElement?.closest('a')).toBeNull();
		await userEvent.click(repository);
		expect(query.catalogSkill).toBeUndefined();
		expect(repository).toAppearBefore(community.getByRole('link', { name: 'anthropics/skills' }));
		await userEvent.click(view.getByRole('combobox', { name: 'Category' }));
		await userEvent.click(await view.findByRole('option', { name: 'Write and plan content' }));
		expect(view.queryByRole('region', { name: 'From n8n' })).not.toBeInTheDocument();
		expect(view.queryByTestId('skill-catalog-n8n-debugging-official')).not.toBeInTheDocument();
		expect(
			view.getByTestId('skill-catalog-coreyhaines31/marketingskills/copywriting'),
		).toBeVisible();
		await userEvent.type(view.getByRole('textbox', { name: 'Search skills' }), 'copywriting');
		expect(view.getAllByTestId('skill-catalog-details')).toHaveLength(1);
		await userEvent.type(view.getByTestId('skill-catalog-search'), ' no match');
		expect(view.getByTestId('skill-catalog-empty')).toHaveTextContent(/search|category/i);
		await view.rerender({ sources: [] });
		expect(track).toHaveBeenCalledTimes(1);
		expect(track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CONTEXT.USER_VIEWED_SKILL_CATALOG,
			expect.objectContaining({ '$feature/173_skills_discover': 'variant' }),
		);
	});

	it('opens a shareable detail page and keeps the search when returning', async () => {
		const view = renderCatalog();
		const entry = SKILL_CATALOG[0];
		await userEvent.type(view.getByTestId('skill-catalog-search'), 'workflow lifecycle');
		const link = view.getByRole('link', {
			name: 'View details for n8n-workflow-lifecycle-official',
		});
		expect(link).toHaveAttribute('href', `?view=discover&catalogSkill=${entry.id}`);
		await userEvent.click(link);
		await view.findByTestId('skill-catalog-detail');
		expect(query.catalogSkill).toBe(entry.id);
		expect(view.getByTestId('skill-catalog')).toHaveFocus();
		await userEvent.click(view.getByRole('button', { name: 'Back to Discover' }));
		await waitFor(() => expect(view.queryByTestId('skill-catalog-detail')).not.toBeInTheDocument());
		expect(view.getByTestId('skill-catalog-search')).toHaveValue('workflow lifecycle');
		expect(
			view.getByRole('link', { name: 'View details for n8n-workflow-lifecycle-official' }),
		).toHaveFocus();
		expect(view.queryByRole('dialog')).not.toBeInTheDocument();
		expect(track.mock.calls.map(([event]) => event)).toEqual([
			TELEMETRY_EVENT.CONTEXT.USER_VIEWED_SKILL_CATALOG,
			TELEMETRY_EVENT.CONTEXT.USER_VIEWED_CATALOG_SKILL,
			TELEMETRY_EVENT.CONTEXT.USER_VIEWED_SKILL_CATALOG,
		]);
		expect(track.mock.calls[1][1]).toMatchObject({
			flow_id: track.mock.calls[0][1].flow_id,
			catalog_skill_id: entry.id,
			opened_from: 'search',
		});
	});
	it('attributes a shared detail link to a direct visit without reporting a list view', async () => {
		query.catalogSkill = SKILL_CATALOG[0].id;
		const view = renderCatalog();
		await view.findByTestId('skill-catalog-detail');
		expect(view.getByTestId('skill-catalog')).toHaveFocus();
		expect(track).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CONTEXT.USER_VIEWED_CATALOG_SKILL,
			expect.objectContaining({
				navigation_source: 'direct_or_unknown',
				'$feature/173_skills_discover': 'variant',
				opened_from: 'direct',
				catalog_skill_id: SKILL_CATALOG[0].id,
			}),
		);
	});
	it('lists the installed scopes in one label on the matching card', () => {
		const entry = SKILL_CATALOG[0];
		const view = renderCatalog({
			props: {
				sources: [
					mock<SkillSourceListItem>({
						projectId: null,
						catalogSkills: [{ id: 'saved-skill', catalogSkillId: entry.id }],
					}),
					mock<SkillSourceListItem>({
						projectId: 'support',
						projectName: 'Support',
						projectType: 'team',
						catalogSkills: [{ id: 'support-skill', catalogSkillId: entry.id }],
					}),
				],
			},
		});
		expect(
			within(view.getByTestId(`skill-catalog-${entry.id}`)).getByText('Added to Global, Support'),
		).toBeVisible();
		expect(view.getAllByTestId('skill-catalog-installed')).toHaveLength(1);
	});
});

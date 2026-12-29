import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { getProject, type Project } from '@n8n/rest-api-client/api/projects';
import { screen } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';

import { PUBLISHED_URL, testApp } from '../../__tests__/fixtures';
import AppSharePopover from './AppSharePopover.vue';

vi.mock('@n8n/rest-api-client/api/projects', () => ({ getProject: vi.fn() }));

const published = testApp({ publishedVersionId: 'v2', publishedUrl: PUBLISHED_URL });

const renderComponent = createComponentRenderer(AppSharePopover, {
	props: { app: published, url: PUBLISHED_URL },
	global: {
		stubs: {
			N8nPopover: { template: '<div><slot name="trigger" /><slot name="content" /></div>' },
			AppLinkField: { props: ['url'], template: '<span data-test-id="link">{{ url }}</span>' },
		},
	},
});

describe('AppSharePopover', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	it('shows the link and the project that can open the app', async () => {
		vi.mocked(getProject).mockResolvedValue({
			id: 'project-1',
			name: 'Sales',
			type: 'team',
		} as Project);
		renderComponent();

		const name = await screen.findByText('Sales');

		expect(name.tagName).toBe('STRONG');
		expect(screen.getByTestId('link')).toHaveTextContent(PUBLISHED_URL);
		expect(screen.getByTestId('app-project-access-note')).toHaveTextContent(
			'This app is available to everyone in the Sales project',
		);
		expect(getProject).toHaveBeenCalledWith(expect.anything(), 'project-1');
	});

	it('falls back to this project when the project cannot be loaded', async () => {
		vi.mocked(getProject).mockRejectedValue(new Error('offline'));
		renderComponent();
		await flushPromises();

		expect(screen.getByTestId('app-project-access-note')).toHaveTextContent(
			'This app is available to everyone in this project',
		);
	});
});

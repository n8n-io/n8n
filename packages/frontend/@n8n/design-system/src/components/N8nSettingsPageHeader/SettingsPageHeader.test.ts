import { render, screen } from '@testing-library/vue';

import N8nSettingsPageHeader from './SettingsPageHeader.vue';

describe('N8nSettingsPageHeader', () => {
	it('renders the title as an h1 by default', () => {
		render(N8nSettingsPageHeader, { props: { title: 'This instance', showDocsLink: false } });

		const title = screen.getByText('This instance');
		expect(title).toBeInTheDocument();
		expect(title.tagName).toBe('H1');
	});

	it('renders the titleTrailing slot alongside the title', () => {
		render(N8nSettingsPageHeader, {
			props: { title: 'This instance', showDocsLink: false },
			slots: { titleTrailing: '<span data-test-id="trailing">Preview</span>' },
		});

		const title = screen.getByText('This instance');
		const trailing = screen.getByTestId('trailing');
		expect(title).toBeInTheDocument();
		expect(trailing).toHaveTextContent('Preview');
		expect(title.parentElement).toBe(trailing.parentElement);
	});

	it('renders the leading slot before the title and the description', () => {
		render(N8nSettingsPageHeader, {
			props: { title: 'Deploy bot', description: 'Deploys workflows.', showDocsLink: false },
			slots: { leading: '<span data-test-id="avatar">Icon</span>' },
		});

		const leading = screen.getByTestId('settings-page-header-leading');
		const title = screen.getByText('Deploy bot');
		expect(leading).toContainElement(screen.getByTestId('avatar'));
		expect(leading.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(leading).not.toContainElement(title);
		expect(leading).not.toContainElement(screen.getByText('Deploys workflows.'));
	});

	it('renders the actions slot after the title and the description', () => {
		render(N8nSettingsPageHeader, {
			props: { title: 'Deploy bot', description: 'Deploys workflows.', showDocsLink: false },
			slots: { actions: '<button>More</button>' },
		});

		const actions = screen.getByTestId('settings-page-header-actions');
		const description = screen.getByText('Deploys workflows.');
		expect(actions).toContainElement(screen.getByRole('button', { name: 'More' }));
		expect(
			actions.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_PRECEDING,
		).toBeTruthy();
	});

	it('renders no actions wrapper without the actions slot', () => {
		render(N8nSettingsPageHeader, { props: { title: 'This instance', showDocsLink: false } });

		expect(screen.queryByTestId('settings-page-header-actions')).not.toBeInTheDocument();
	});

	// Some pages style the description with `header > p`, so the slots must not wrap it.
	it.each([
		['without side slots', {}],
		[
			'with leading and actions slots',
			{ leading: '<span>Icon</span>', actions: '<button>More</button>' },
		],
	])('keeps the title and the description as direct children of the header %s', (_, slots) => {
		const { container } = render(N8nSettingsPageHeader, {
			props: { title: 'Deploy bot', description: 'Deploys workflows.', showDocsLink: false },
			slots,
		});

		const header = container.querySelector('header');
		expect(header?.querySelector(':scope > p')).toHaveTextContent('Deploys workflows.');
		expect(header?.querySelector(':scope > h1')).toHaveTextContent('Deploy bot');
	});

	it('renders no leading wrapper without the leading slot', () => {
		render(N8nSettingsPageHeader, { props: { title: 'This instance', showDocsLink: false } });

		expect(screen.queryByTestId('settings-page-header-leading')).not.toBeInTheDocument();
	});

	it('renders the title with the requested heading tag', () => {
		render(N8nSettingsPageHeader, {
			props: { title: 'This instance', headingTag: 'h2', showDocsLink: false },
		});

		expect(screen.getByText('This instance').tagName).toBe('H2');
	});

	it('renders the description', () => {
		render(N8nSettingsPageHeader, {
			props: {
				title: 'This instance',
				description: 'Plan, usage and version.',
				showDocsLink: false,
			},
		});

		expect(screen.getByText('Plan, usage and version.')).toBeInTheDocument();
	});

	it('renders the docs link on by default with the default "documentation" label', () => {
		render(N8nSettingsPageHeader, {
			props: {
				title: 'This instance',
				description: 'Plan, usage and version.',
				docsUrl: 'https://docs.n8n.io',
			},
		});

		const link = screen.getByRole('link', { name: 'documentation' });
		expect(link).toHaveAttribute('href', 'https://docs.n8n.io');
	});

	it('hides the docs link when showDocsLink is false', () => {
		render(N8nSettingsPageHeader, {
			props: {
				title: 'This instance',
				description: 'Plan, usage and version.',
				docsUrl: 'https://docs.n8n.io',
				showDocsLink: false,
			},
		});

		expect(screen.queryByRole('link')).not.toBeInTheDocument();
		expect(screen.queryByTestId('settings-page-header-docs')).not.toBeInTheDocument();
	});

	it('renders custom leading copy and a custom label', () => {
		render(N8nSettingsPageHeader, {
			props: {
				title: 'API keys',
				description: 'Use your API keys to control n8n programmatically.',
				docsLeadingText: 'Read the ',
				docsLabel: 'API reference',
				docsUrl: 'https://docs.n8n.io/api/',
			},
		});

		expect(screen.getByText(/Read the/)).toBeInTheDocument();
		expect(screen.getByRole('link', { name: 'API reference' })).toBeInTheDocument();
	});

	it('drops the leading copy when docsLeadingText is explicitly empty', () => {
		render(N8nSettingsPageHeader, {
			props: {
				title: 'Migration report',
				description: 'Learn more about all breaking changes in our',
				docsUrl: 'https://docs.n8n.io',
				docsLeadingText: '',
			},
		});

		expect(screen.getByRole('link', { name: 'documentation' })).toBeInTheDocument();
		expect(screen.queryByText(/Learn more in the/)).not.toBeInTheDocument();
	});

	it('renders the docs link as an N8nExternalLink that opens in a new tab', () => {
		render(N8nSettingsPageHeader, {
			props: {
				title: 'This instance',
				description: 'Plan, usage and version.',
				docsUrl: 'https://docs.n8n.io',
			},
		});

		const link = screen.getByRole('link', { name: 'documentation' });
		expect(link).toHaveAttribute('target', '_blank');
		expect(link).toHaveAttribute('rel', 'noopener noreferrer');
	});

	it('renders the docs link in the inline treatment, followed by the external-link icon', () => {
		render(N8nSettingsPageHeader, {
			props: {
				title: 'This instance',
				description: 'Plan, usage and version.',
				docsUrl: 'https://docs.n8n.io',
			},
		});

		const link = screen.getByRole('link', { name: 'documentation' });
		// `inline` is what sizes the link to the description text instead of the standalone pill.
		expect(link).toHaveClass('inline');

		const icon = link.querySelector('[data-icon="external-link"]') as HTMLElement;
		expect(icon).toBeInTheDocument();
		// The icon is decorative, so it is hidden from assistive tech and excluded from the link name.
		expect(icon).toHaveAttribute('aria-hidden', 'true');
		expect(link).toHaveAccessibleName('documentation');
	});

	it('warns and renders a non-navigational placeholder when shown without a docsUrl', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		render(N8nSettingsPageHeader, {
			props: { title: 'This instance', description: 'Plan, usage and version.' },
		});

		// Placeholder text is still shown to nudge the developer, but it is not a real link,
		// nor a focusable no-op control.
		const placeholder = screen.getByTestId('settings-page-header-docs');
		expect(placeholder).toHaveTextContent('documentation');
		expect(placeholder).not.toHaveAttribute('href');
		expect(placeholder).toBeDisabled();
		expect(screen.queryByRole('link')).not.toBeInTheDocument();
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('docsUrl'));

		warn.mockRestore();
	});
});

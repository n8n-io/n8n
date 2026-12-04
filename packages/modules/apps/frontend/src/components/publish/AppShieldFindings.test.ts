import type { AppShieldReport, AppShieldReportedFinding } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { screen, within } from '@testing-library/vue';

import AppShieldFindings from './AppShieldFindings.vue';

function finding(overrides: Partial<AppShieldReportedFinding> = {}): AppShieldReportedFinding {
	return {
		provider: 'webhook',
		blocking: true,
		severity: 'high',
		title: 'lodash 4.17.20 has a known advisory',
		description: 'Update lodash to 4.17.21 or later.',
		...overrides,
	};
}

function report(overrides: Partial<AppShieldReport> = {}): AppShieldReport {
	return { threshold: 'high', findings: [], failures: [], ...overrides };
}

const renderComponent = createComponentRenderer(AppShieldFindings);

describe('AppShieldFindings', () => {
	it('names the threshold in the summary', () => {
		renderComponent({ props: { report: report({ findings: [finding()] }) } });

		expect(screen.getByTestId('app-shield-summary')).toHaveTextContent('rated High or above');
	});

	it('lists blocking findings first, from the highest severity', () => {
		renderComponent({
			props: {
				report: report({
					findings: [
						finding({ title: 'Low issue', severity: 'low', blocking: false }),
						finding({ title: 'High issue', severity: 'high' }),
						finding({ title: 'Critical issue', severity: 'critical' }),
					],
				}),
			},
		});

		const blocking = screen.getByTestId('app-shield-section-blocking');
		expect(blocking).toHaveTextContent('Blocking issues (2)');
		const titles = within(blocking)
			.getAllByTestId('app-shield-finding')
			.map((item) => item.textContent);
		expect(titles[0]).toContain('Critical issue');
		expect(titles[1]).toContain('High issue');
		expect(screen.getByTestId('app-shield-section-other')).toHaveTextContent('Low issue');
	});

	it('hides a section without findings', () => {
		renderComponent({ props: { report: report({ findings: [finding()] }) } });

		expect(screen.queryByTestId('app-shield-section-other')).not.toBeInTheDocument();
	});

	it('shows the file, line, provider and advisory link', () => {
		renderComponent({
			props: {
				report: report({
					findings: [
						finding({
							file: 'package-lock.json',
							line: 42,
							ruleId: 'GHSA-xxxx',
							url: 'https://scanner.example.com/advisories/GHSA-xxxx',
						}),
					],
				}),
			},
		});

		expect(screen.getByTestId('app-shield-finding-location')).toHaveTextContent(
			'package-lock.json:42',
		);
		expect(screen.getByTestId('app-shield-finding')).toHaveTextContent('Your security scanner');
		expect(screen.getByTestId('app-shield-finding-link')).toHaveTextContent('GHSA-xxxx');
		expect(screen.getByTestId('app-shield-finding')).toHaveTextContent(
			/package-lock\.json:42\s*·\s*Your security scanner\s*·\s*GHSA-xxxx/,
		);
	});

	it('names the tool that found the issue when the provider sends it', () => {
		renderComponent({
			props: { report: report({ findings: [finding({ tool: 'Semgrep' })] }) },
		});

		expect(screen.getByTestId('app-shield-finding-source')).toHaveTextContent('Semgrep');
	});

	it('shows the name of an unknown provider as it is', () => {
		renderComponent({
			props: { report: report({ findings: [finding({ provider: 'acme-scanner' })] }) },
		});

		expect(screen.getByTestId('app-shield-finding')).toHaveTextContent('acme-scanner');
	});

	it('says which provider did not finish and why', () => {
		renderComponent({
			props: {
				report: report({
					failures: [{ provider: 'webhook', reason: 'No response after 30000 ms.' }],
				}),
			},
		});

		expect(screen.getByTestId('app-shield-summary')).toHaveTextContent(
			"couldn't finish your organization's security checks",
		);
		expect(screen.getByTestId('app-shield-failure-webhook')).toHaveTextContent(
			'Your security scanner',
		);
		expect(screen.getByTestId('app-shield-failure-webhook')).toHaveTextContent(
			'No response after 30000 ms.',
		);
	});
});

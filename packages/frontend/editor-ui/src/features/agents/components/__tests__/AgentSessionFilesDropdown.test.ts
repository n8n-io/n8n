import type { AgentSessionFile } from '@n8n/api-types';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import AgentSessionFilesDropdown from '@/features/agents/components/AgentSessionFilesDropdown.vue';

const file: AgentSessionFile = {
	fileId: 'f-1',
	fileName: 'reports/q1.csv',
	mimeType: 'text/csv',
	sizeBytes: 3,
	source: 'sandbox',
	createdAt: '2026-10-29T10:00:00.000Z',
};

const N8nDropdownMenuStub = {
	name: 'N8nDropdownMenu',
	props: ['items'],
	emits: ['select'],
	template: `
		<div>
			<slot name="trigger" />
			<button
				v-for="item in items"
				:key="item.id"
				:data-icon="item.icon.value"
				data-test-id="session-file-item"
				@click="$emit('select', item.id)"
			>{{ item.label }}</button>
		</div>
	`,
};

const renderComponent = createComponentRenderer(AgentSessionFilesDropdown, {
	props: {
		files: [file],
		fileHref: (fileId: string) => `/files/${fileId}`,
	},
	global: {
		stubs: { N8nDropdownMenu: N8nDropdownMenuStub, DropdownMenu: N8nDropdownMenuStub },
	},
});

describe('AgentSessionFilesDropdown', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('shows the toggle and one item for each file', () => {
		const { getByTestId, getAllByTestId } = renderComponent();

		expect(getByTestId('agent-session-files-toggle')).toBeInTheDocument();
		const items = getAllByTestId('session-file-item');
		expect(items).toHaveLength(1);
		expect(items[0]).toHaveTextContent('reports/q1.csv');
		expect(items[0]).toHaveAttribute('data-icon', 'table');
	});

	it('downloads the file with its base name when the user selects it', async () => {
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
			this: HTMLAnchorElement,
		) {
			expect(this.getAttribute('href')).toBe('/files/f-1');
			expect(this.download).toBe('q1.csv');
		});
		const { getByTestId } = renderComponent();

		await userEvent.click(getByTestId('session-file-item'));

		expect(click).toHaveBeenCalledTimes(1);
	});
});

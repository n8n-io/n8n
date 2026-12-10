import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';

import JsonRenderBlock from '../JsonRenderBlock.vue';

const INTERACTIVE_SPEC = [
	'{"op":"add","path":"/root","value":"card"}',
	'{"op":"add","path":"/state","value":{"tab":"overview","channel":"slack"}}',
	'{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"Morning Brief","subtitle":"Updated 2 items"},"children":["tabs","actions"]}}',
	'{"op":"add","path":"/elements/tabs","value":{"type":"Tabs","props":{"tabs":[{"value":"overview","label":"Overview"},{"value":"changes","label":"Changes"}],"value":{"$bindState":"/tab"}},"children":["panel-overview","panel-changes"]}}',
	'{"op":"add","path":"/elements/panel-overview","value":{"type":"Text","props":{"text":"Overview body text"},"visible":{"$state":"/tab","eq":"overview"},"children":[]}}',
	'{"op":"add","path":"/elements/panel-changes","value":{"type":"Callout","props":{"theme":"warning","title":"Draft only","text":"Publish to activate."},"visible":{"$state":"/tab","eq":"changes"},"children":[]}}',
	'{"op":"add","path":"/elements/actions","value":{"type":"Stack","props":{"direction":"horizontal","gap":"xs"},"children":["btn-send","btn-open"]}}',
	'{"op":"add","path":"/elements/btn-send","value":{"type":"Button","props":{"label":"Confirm channel","variant":"primary"},"on":{"press":{"action":"sendMessage","params":{"text":{"$template":"Use ${/channel} for delivery"}}}},"children":[]}}',
	'{"op":"add","path":"/elements/btn-open","value":{"type":"Button","props":{"label":"Open workflow"},"on":{"press":{"action":"openResource","params":{"resourceType":"workflow","resourceId":"wf-42"}}},"children":[]}}',
].join('\n');

const renderBlock = createComponentRenderer(JsonRenderBlock);

describe('JsonRenderBlock', () => {
	it('renders a streaming loading skeleton before the root element arrives', () => {
		const { getByTestId } = renderBlock({
			props: {
				source: '{"op":"add","path":"/root","value":"card"}\n',
				streaming: true,
			},
		});

		expect(getByTestId('gen-ui-loading')).toBeTruthy();
	});

	it('renders design-system components, switches tabs reactively, and dispatches host actions', async () => {
		const user = userEvent.setup();
		const onSendMessage = vi.fn();
		const onOpenResource = vi.fn();

		const { getByText, queryByText } = renderBlock({
			props: {
				source: INTERACTIVE_SPEC,
				streaming: false,
				onSendMessage,
				onOpenResource,
			},
		});

		expect(getByText('Morning Brief')).toBeTruthy();
		expect(getByText('Overview body text')).toBeTruthy();
		expect(queryByText('Draft only')).toBeNull();

		await user.click(getByText('Changes'));

		expect(queryByText('Overview body text')).toBeNull();
		expect(getByText('Draft only')).toBeTruthy();

		await user.click(getByText('Confirm channel'));
		expect(onSendMessage).toHaveBeenCalledWith('Use slack for delivery');

		await user.click(getByText('Open workflow'));
		expect(onOpenResource).toHaveBeenCalledWith({
			resourceType: 'workflow',
			resourceId: 'wf-42',
			projectId: undefined,
		});
	});

	it('falls back to a code block when settled input is not a valid spec', () => {
		const { queryByTestId, container } = renderBlock({
			props: {
				source: '{ broken json',
				streaming: false,
			},
		});

		expect(queryByTestId('gen-ui-card')).toBeNull();
		expect(container.textContent).toContain('{ broken json');
	});
});

import { E2E_TEST_NODE_NAME } from '../../../../../config/constants';
import { test, expect } from '../../../../../fixtures/base';
import { MessageBox } from '../../../../../pages/components/messageBoxLocators';

const NO_CREDENTIALS_MESSAGE = 'Add your credential';
const INVALID_CREDENTIALS_MESSAGE = 'Check your credential';
const MODE_SELECTOR_LIST = 'From list';

test.describe(
	'Resource Locator',
	{
		annotation: [{ type: 'owner', description: 'Knowledge' }],
	},
	() => {
		test.beforeEach(async ({ n8n }) => {
			// Each test gets its own project so credentials created in one test
			// (e.g. the unconnected OAuth credential below) cannot auto-attach to
			// nodes in concurrently running tests of this file.
			await n8n.start.fromNewProjectBlankCanvas();
		});

		test('should render both RLC components in google sheets', async ({ n8n }) => {
			await n8n.canvas.addNode('Manual Trigger');
			await n8n.canvas.addNode('Google Sheets', { closeNDV: false, action: 'Update row in sheet' });

			await expect(n8n.ndv.getResourceLocator('documentId')).toBeVisible();
			await expect(n8n.ndv.getResourceLocator('sheetName')).toBeVisible();
			await expect(n8n.ndv.getResourceLocatorModeSelectorInput('documentId')).toHaveValue(
				MODE_SELECTOR_LIST,
			);
			await expect(n8n.ndv.getResourceLocatorModeSelectorInput('sheetName')).toHaveValue(
				MODE_SELECTOR_LIST,
			);
		});

		test('should show appropriate error when credentials are not set', async ({ n8n }) => {
			await n8n.canvas.addNode('Manual Trigger');
			await n8n.canvas.addNode('Google Sheets', { closeNDV: false, action: 'Update row in sheet' });

			await expect(n8n.ndv.getResourceLocator('documentId')).toBeVisible();

			await n8n.ndv.getResourceLocatorInput('documentId').click();

			await expect(n8n.ndv.getResourceLocatorErrorMessage('documentId')).toContainText(
				NO_CREDENTIALS_MESSAGE,
			);
		});

		test('should show create credentials modal when clicking "add your credential"', async ({
			n8n,
		}) => {
			await n8n.canvas.addNode('Manual Trigger');
			await n8n.canvas.addNode('Google Sheets', { closeNDV: false, action: 'Update row in sheet' });

			await expect(n8n.ndv.getResourceLocator('documentId')).toBeVisible();

			await n8n.ndv.getResourceLocatorInput('documentId').click();

			await expect(n8n.ndv.getResourceLocatorErrorMessage('documentId')).toContainText(
				NO_CREDENTIALS_MESSAGE,
			);

			await n8n.ndv.getResourceLocatorAddCredentials('documentId').click();

			await expect(n8n.canvas.credentialModal.getModal()).toBeVisible();
		});

		test('should show appropriate error when credentials are not valid', async ({ n8n }) => {
			await n8n.canvas.addNode('Manual Trigger');
			await n8n.canvas.addNode('Google Sheets', { closeNDV: false, action: 'Update row in sheet' });

			// Add OAuth2 credentials without connecting
			await n8n.ndv.clickCreateNewCredential();

			await expect(n8n.canvas.credentialModal.getModal()).toBeVisible();

			await n8n.canvas.credentialModal.fillAllFields({
				clientId: 'dummy-client-id',
				clientSecret: 'dummy-client-secret',
			});

			// OAuth: Save button is hidden. Click Connect to trigger implicit save.
			const credentialSaved = n8n.page.waitForResponse(
				(resp) => resp.url().includes('/rest/credentials') && resp.request().method() === 'POST',
			);
			const popupPromise = n8n.page.context().waitForEvent('page');
			await n8n.canvas.credentialModal.oauthConnectButton.click();
			await credentialSaved;
			const popup = await popupPromise;
			await popup.close();

			await n8n.canvas.credentialModal.close();
			// Close warning modal about not connecting the OAuth credentials
			const closeButton = new MessageBox(n8n.page).buttonByText('Close');
			await closeButton.click();
			await expect(n8n.ndv.getCredentialSelect()).toHaveValue(/\S/);

			await n8n.ndv.getResourceLocatorInput('documentId').click();

			await expect(n8n.ndv.getResourceLocatorErrorMessage('documentId')).toContainText(
				INVALID_CREDENTIALS_MESSAGE,
			);
		});

		test('should show appropriate errors when search filter is required', async ({ n8n }) => {
			await n8n.canvas.addNode('GitHub', { closeNDV: false, trigger: 'On pull request' });

			await expect(n8n.ndv.getResourceLocator('owner')).toBeVisible();
			await n8n.ndv.getResourceLocatorInput('owner').click();

			await expect(n8n.ndv.getResourceLocatorErrorMessage('owner')).toContainText(
				NO_CREDENTIALS_MESSAGE,
			);
		});

		test('should reset resource locator when dependent field is changed', async ({ n8n }) => {
			await n8n.canvas.addNode('Manual Trigger');
			await n8n.canvas.addNode('Google Sheets', { closeNDV: false, action: 'Update row in sheet' });

			await n8n.ndv.setRLCValue('documentId', '123');
			await n8n.ndv.setRLCValue('sheetName', '123', 1);
			await n8n.ndv.setRLCValue('documentId', '321');

			await expect(n8n.ndv.getResourceLocatorInputField('sheetName')).toHaveValue('');
		});

		// unlike RMC and remote options, RLC does not support loadOptionDependsOn
		test('should retrieve list options when other params throw errors', async ({ n8n }) => {
			await n8n.canvas.addNode(E2E_TEST_NODE_NAME, { closeNDV: false, action: 'Resource Locator' });

			await n8n.ndv.getResourceLocatorInput('rlc').click();

			// A page of list options is 5 items. The dropdown auto-fetches a second
			// page when the first one doesn't fill the viewport, so assert a full
			// first page is visible rather than an exact total count. Assert a
			// popper is present (not an exact count) — unrelated tooltips (e.g. the
			// error tooltip induced below) also match the visible-popper selector,
			// so requiring exactly one is flaky.
			await expect(n8n.ndv.getVisiblePopper().first()).toBeVisible();
			await expect(n8n.ndv.getResourceLocatorItems().nth(4)).toBeVisible();

			await n8n.ndv.setInvalidExpression({ fieldName: 'fieldId' });

			await n8n.ndv.getInputPanel().click(); // remove focus from input, hide expression preview

			// wait for the expression to be evaluated and show the error
			await expect(n8n.ndv.getParameterInputHint()).toContainText('ERROR');

			await n8n.ndv.getResourceLocatorInput('rlc').click();

			await expect(n8n.ndv.getVisiblePopper().first()).toBeVisible();
			await expect(n8n.ndv.getResourceLocatorItems().nth(4)).toBeVisible();
		});
	},
);

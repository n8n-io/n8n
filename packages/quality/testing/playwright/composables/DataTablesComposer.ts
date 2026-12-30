import type { n8nPage } from '../pages/n8nPage';

export class DataTableComposer {
	constructor(private readonly n8n: n8nPage) {}

	async createNewDataTable(name: string) {
		const nameInput = this.n8n.dataTable.getNewDataTableNameInput();
		await nameInput.fill(name);
		await this.n8n.dataTable.getFromScratchOption().click();
		await this.n8n.dataTable.getProceedFromSelectButton().click();
		// The app opens the details page after the create request completes. A navigation before that cancels the request.
		await this.n8n.dataTableDetails.getPageWrapper().waitFor({ state: 'visible' });
	}
}

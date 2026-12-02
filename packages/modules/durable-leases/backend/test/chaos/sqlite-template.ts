import { initSqliteTemplateDb } from '@n8n/backend-test-utils/dist/test-db.js';

const [settingsFolder] = process.argv.slice(2);

void initSqliteTemplateDb(settingsFolder).then(
	() => process.exit(0),
	(error) => {
		console.error(error);
		process.exit(1);
	},
);

import { createVitestConfigWithDecorators } from '@n8n/vitest-config/node-decorators';

export default createVitestConfigWithDecorators(
	{},
	{ pinCjs: ['@n8n/backend-common', '@n8n/decorators'] },
);

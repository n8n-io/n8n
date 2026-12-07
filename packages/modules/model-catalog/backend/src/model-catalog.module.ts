import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';

@BackendModule({ name: 'model-catalog' })
export class ModelCatalogModule implements ModuleInterface {}

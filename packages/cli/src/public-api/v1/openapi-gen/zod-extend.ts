import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

// Must run before the generator builds a schema that calls `.openapi()`. zod 4 gives a schema its
// methods when it is created, so the patch reaches only schemas created after it. `@n8n/api-types`
// runs the same patch, and a second call does nothing.
extendZodWithOpenApi(z);

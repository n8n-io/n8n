import { Z } from '../../zod-class';
import { tagPublicSchema } from '../tag/tag-public.dto';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

// Same shape as `WorkflowTagsPublicDto`, but a separate class on purpose: the generator names the
// shared OpenAPI component after the class, so reusing that one would point the executions paths
// at a schema called `workflowTagsPublicDto`.
export class ExecutionTagsPublicDto extends Z.array(tagPublicSchema, { max: ARRAY_MAX_LENGTH }) {}

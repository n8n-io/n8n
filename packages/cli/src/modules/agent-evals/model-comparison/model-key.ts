import type { ModelRef } from '@n8n/api-types';

/** The identity of a model in a comparison: the same model with another credential is another model. */
export const modelKeyOf = ({ model, credential }: ModelRef): string => `${model}@${credential}`;

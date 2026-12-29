# AGENTS.md

- **DTO `safeParse` overrides:** a DTO that overrides `static safeParse` must accept
  `params?: DtoParseParams` and pass it to its schema's `safeParse`. The request registries pass
  `abortEarly` this way to stop at the first issue. `src/__tests__/dto-safe-parse-params.test.ts`
  checks every exported DTO.

# Review rules (legacy — migrating to `REVIEW.md`)

These markdown files hold review rules originally written for our previous AI
reviewer. They are kept here temporarily while each owning team migrates its
rules to `REVIEW.md` files read by **DevHub Reviews**.

DevHub Reviews reads `REVIEW.md` files hierarchically: for a changed file, every
`REVIEW.md` from the repository root down to the directory of the file applies,
with the nearest file winning. See the root [`REVIEW.md`](../../REVIEW.md) for
the format.

## Layout

| Directory        | Scope                                                                                                  | Migration ticket |
|------------------|--------------------------------------------------------------------------------------------------------|------------------|
| `security/`      | backend packages, nodes, and the frontend render surface                                               | SEC-1811         |
| `backend/`       | `cli`, `@n8n/db`, `core`, `workflow`, node packages                                                    | CAP-975          |
| `db-migrations/` | `@n8n/db` migrations + their tests in `cli`                                                            | CET-1493         |
| `frontend/`      | `packages/frontend`                                                                                    | COREEX-13        |
| `qa-dx/`         | `.github`, `docker`, `scripts`, `patches`, `packages/quality`, the lint/test/TS config packages, baselines | DEVP-2154        |
| `testing/`       | any package with a test suite                                                                          | DEVP-2153        |

Do not add new rules here. Add new review rules to the appropriate `REVIEW.md`
file instead, and remove each legacy file once its rules have been migrated.

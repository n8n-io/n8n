# Base images and pinning

Applies to: `docker/docker-bake.hcl`, `docker/images/**/Dockerfile*`.

`@n8n/code-health` (`docker-conventions`) already enforces `tag@sha256:...`
format in `docker/docker-bake.hcl` and bans default pin `ARG`s in bake-owned
Dockerfiles. Do not repeat those.

Flag:
- a diff editing a tag without its digest (or digest without its tag);
- pinning an image published from a non-master branch, or mixing input changes
  and pin updates for `n8nio/base` / `n8nio/node-pc` in one PR;
- a Node bump whose `NODE_VERSION`, builder, and runtime pins disagree;
- a runtime stage installing a compiler or build dependency.

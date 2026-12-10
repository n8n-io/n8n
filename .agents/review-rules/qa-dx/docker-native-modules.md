# Native module builds in the Docker images

Applies to: `docker/images/**/Dockerfile*`.

`@n8n/code-health` (`docker-conventions`) already blocks `npm rebuild` and
`npx node-gyp`. Do not repeat those.

Flag:
- `npm install` inside a native-module build stage;
- removal of `rm -rf prebuilds`, or a new native module added without one
  (Alpine musl lacks `/etc/alpine-release`, so `node-gyp-build` loads glibc
  prebuilds and crashes);
- moving `COPY ./compiled` (or application code) above a native compile step,
  or folding a native build into the app stage.

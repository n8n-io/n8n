# Native module builds in the Docker images

Applies to: `docker/images/**/Dockerfile*`.

`@n8n/code-health` (`docker-conventions`) already blocks `npm rebuild` (in pnpm
trees) and `npx node-gyp`. Do not repeat those.

Flag:
- `npm install` inside a native-module build stage;
- bare `node-gyp` commands that bypass npm's bundled
  `/usr/local/lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js`;
- removal of `rm -rf prebuilds`, or a new native module added without one (the
  hardened DHI Alpine base lacks `/etc/alpine-release`, so `node-gyp-build`
  loads glibc prebuilds and crashes);
- moving `COPY ./compiled` (or application code) above a native compile step,
  or folding a native build into the app stage.

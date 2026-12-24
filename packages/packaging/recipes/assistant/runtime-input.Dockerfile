FROM n8n-runtime AS inputs
COPY stage-input.mjs /tmp/stage-assistant-volume.mjs
RUN --network=none node /tmp/stage-assistant-volume.mjs \
    /tmp/assistant-volume-input /usr/local/lib/node_modules/n8n --runtime

FROM scratch AS volume-input
COPY --from=inputs /tmp/assistant-volume-input/ /

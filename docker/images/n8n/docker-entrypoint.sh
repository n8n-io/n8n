#!/bin/sh
if [ -d /opt/custom-certificates ]; then
  echo "Trusting custom certificates from /opt/custom-certificates."
  export NODE_OPTIONS="--use-openssl-ca $NODE_OPTIONS"
  export SSL_CERT_DIR=/opt/custom-certificates
  c_rehash /opt/custom-certificates
fi

if [ "$#" -gt 0 ]; then
  # Got started with arguments
  exec node --max-opt=1 /usr/local/lib/node_modules/n8n/bin/n8n "$@"
else
  # Got started without arguments
  exec node --max-opt=1 /usr/local/lib/node_modules/n8n/bin/n8n
fi

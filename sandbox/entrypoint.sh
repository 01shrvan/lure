#!/bin/sh
set -e
chown -R node:node /work /home/node
exec setpriv --reuid=node --regid=node --init-groups env HOME=/home/node USER=node "$@"

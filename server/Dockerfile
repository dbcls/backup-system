# No stage sets USER, so the containers run as root. Under rootless podman and
# rootless Docker, root in the container is the host user who started it, and
# any other user in the container is a subordinate uid on the host, so the
# files that user writes to a bind mount are not owned by the host user.
FROM docker.io/library/node:26-trixie-slim AS node
ENV NODE_ENV=development
WORKDIR /app

# Development: the sources are bind-mounted over /app and the modules are
# installed into a named volume, so the image has neither.
FROM node AS dev
CMD ["npm", "run", "dev"]

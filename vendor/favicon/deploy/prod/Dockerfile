FROM node:24.5.0-alpine AS server

WORKDIR /app

ENV YARN_RC_FILENAME=.yarnrc-favicon.yml PORT=3005 HOST=0.0.0.0 STORAGE_LOCAL_PATH=/app/.local-storage
COPY package.json yarn.lock .yarnrc-favicon.yml ./
ENV npm_config_nodedir=/usr/local
ENV PATH=/opt/favicon-yarn/node_modules/.bin:$PATH
RUN npm install --prefix /opt/favicon-yarn --no-save --ignore-scripts @yarnpkg/cli-dist@4.11.0 \
  && apk add --no-cache --virtual .build-deps python3 make g++ \
  && yarn install --immutable \
  && apk del .build-deps

COPY . .
RUN yarn build

EXPOSE 3005
CMD ["node", "dist/main"]

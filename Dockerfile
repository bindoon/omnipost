FROM node:22-alpine

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund --legacy-peer-deps

COPY cli.mjs ./
COPY bridge ./bridge
COPY extension ./extension
COPY src ./src
COPY web ./web

RUN mkdir -p /app/.local

ENV NODE_ENV=production
ENV OMNIPOST_HOST=0.0.0.0

EXPOSE 4318

CMD ["node", "cli.mjs", "serve"]

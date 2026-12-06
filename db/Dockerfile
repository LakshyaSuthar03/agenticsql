FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY db/package.json db/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace=db --include-workspace-root=false
COPY tsconfig.base.json ./
COPY db/ db/
WORKDIR /app/db
USER node
CMD ["sh", "-c", "npm run provision && npm run migrate && npm run seed"]

# Dialer se buildea localmente (npm run build en dialer/) antes del git push.
# Railway solo instala dependencias del servidor y sirve el build ya generado.

FROM node:18-alpine
WORKDIR /app
COPY server/package.json server/package-lock.json* ./
RUN npm install --omit=dev
COPY server/ .
COPY dialer/dist/ ./public
EXPOSE 4000
CMD ["node", "src/index.js"]

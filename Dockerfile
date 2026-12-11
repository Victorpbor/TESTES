FROM node:22-alpine
WORKDIR /app
COPY painel-servidor.js painel-win-tempo-real.html ./
ENV PORT=8080 DATA_DIR=/data TZ=America/Sao_Paulo
RUN mkdir -p /data && chown node /data
USER node
EXPOSE 8080
CMD ["node", "painel-servidor.js"]

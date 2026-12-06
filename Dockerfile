# GramPilot: Node server + ffmpeg (video rendering) + a bold font.
FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
# Free voiceover: Piper (open-source text-to-speech) and one English voice.
ADD https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_x86_64.tar.gz /tmp/piper.tgz
ADD https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/lessac/medium/en_US-lessac-medium.onnx /opt/voices/voice.onnx
ADD https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json /opt/voices/voice.onnx.json
RUN tar -xzf /tmp/piper.tgz -C /opt && rm /tmp/piper.tgz && chmod +x /opt/piper/piper
ENV PIPER_PATH=/opt/piper/piper PIPER_MODEL=/opt/voices/voice.onnx
WORKDIR /app
COPY package.json server.js .env.example ./
COPY lib ./lib
COPY public ./public
# Mount a persistent volume at /data on the host: it holds the database and the rendered videos.
ENV NODE_ENV=production PORT=8080 DB_PATH=/data/grampilot.db TRUST_PROXY=1
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]

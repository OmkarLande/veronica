// Writes a Brotli copy beside each text asset. The server sends these; Caddy, in front of it, has no Brotli encoder.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { brotliCompressSync } from "node:zlib"; // quality 11 by default

const dir = fileURLToPath(new URL("../../static/assets/", import.meta.url));
for (const file of fs.readdirSync(dir).filter((f) => /\.(js|css|svg)$/.test(f))) {
  fs.writeFileSync(`${dir}${file}.br`, brotliCompressSync(fs.readFileSync(dir + file)));
}

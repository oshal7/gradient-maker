// Bundle the importable plugin into a single distributable zip:
//   manifest.json + dist/code.js + dist/ui.html
// Run after `npm run build`. Used by CI to attach a release asset.
import { createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const out = `chroma-ai-plugin-v${pkg.version}.zip`;

// Prefer the system `zip`; fall back to a pure-Node writer if unavailable.
// Paths are preserved (NO -j) so manifest.json's "dist/code.js" reference
// resolves after unzipping.
const files = ["manifest.json", "dist/code.js", "dist/ui.html", "README.md"];
const zip = spawnSync("zip", ["-q", out, ...files], { cwd: root, stdio: "inherit" });

if (zip.status === 0) {
  console.log(`[chroma] packaged → ${out}`);
} else {
  await zipWithNode(root, out, files);
}

// Minimal STORE-method zip writer (no compression) so packaging never needs a
// system binary. Good enough for three small text files.
async function zipWithNode(cwd, outName, entries) {
  const crc32 = (buf) => {
    let c = ~0;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const name of entries) {
    const data = await readFile(resolve(cwd, name));
    const nameBuf = Buffer.from(name); // preserve relative path (e.g. dist/code.js)
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  const stream = createWriteStream(resolve(cwd, outName));
  stream.write(Buffer.concat([...chunks, centralBuf, end]));
  stream.end();
  console.log(`[chroma] packaged (node) → ${outName}`);
}

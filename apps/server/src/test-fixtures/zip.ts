/** Archives built by tests; not used by the panel itself. */
import { deflateRawSync } from 'node:zlib';

export type ZipTestEntry = {
  name: string;
  contents: Buffer;
  compression?: 0 | 8;
  /** Uncompressed size written into the central directory, matching the actual size by default; used to simulate an archive that lies about its size */
  declaredSize?: number;
};

/** A hand-written minimal ZIP (local file header + central directory + EOCD), without relying on external tools. */
export function createZip(entries: readonly ZipTestEntry[]): Buffer {
  const localEntries: Buffer[] = [];
  const centralEntries: Buffer[] = [];
  let localOffset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const compression = entry.compression ?? 0;
    const compressed = compression === 8 ? deflateRawSync(entry.contents) : entry.contents;
    const declared = entry.declaredSize ?? entry.contents.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(compression, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(declared, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(compression, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(declared, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(localOffset, 42);
    localEntries.push(local, name, compressed);
    centralEntries.push(central, name);
    localOffset += local.length + name.length + compressed.length;
  }
  const centralSize = centralEntries.reduce((total, entry) => total + entry.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localEntries, ...centralEntries, eocd]);
}

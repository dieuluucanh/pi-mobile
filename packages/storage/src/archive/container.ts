/**
 * The single bounded ZIP archive-container boundary (plan step 21).
 *
 * This is the only module that imports the reviewed `fflate` 0.8.4 package.
 * It owns deterministic ZIP bytes and strict, fail-closed reading:
 * - path confinement, duplicate and case-colliding paths, entry count,
 *   compressed/uncompressed totals, per-entry size and compression ratio;
 * - store/deflate only, no encryption, no ZIP64, no directory/symlink entries;
 * - local/central header consistency, bounds/overlap checks, CRC-32 and exact
 *   uncompressed-size verification;
 * - deterministic writing (sorted entries, fixed timestamp, fixed flags/no
 *   extra fields) so tests can inspect exact archive content.
 */
import { deflateSync, inflateSync } from 'fflate';

import {
  portabilityFailure,
  resolveArchiveLimits,
  validateArchiveEntries,
  validateArchivePath,
  validateUncompressedEntries,
  type ArchiveEntry,
  type ArchiveLimits,
  type PortabilityResult,
} from '@pi-mobile/core';

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const UTF8_FLAG = 0x0800;
const DATA_DESCRIPTOR_FLAG = 0x0008;
const ENCRYPTED_FLAG = 0x0001;
const STRONG_ENCRYPTION_FLAG = 0x0040;
const FIXED_DOS_TIME = 0;
const FIXED_DOS_DATE = ((2000 - 1980) << 9) | (1 << 5) | 1;
const MAX_LOCAL_NAME_BYTES = 65535;
const MAX_ENTRY_COUNT_FIELD = 0xffff;
const MAX_UINT32 = 0xffffffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function read16(data: Uint8Array, offset: number): number {
  return data[offset]! | (data[offset + 1]! << 8);
}

function read32(data: Uint8Array, offset: number): number {
  return (
    (data[offset]! |
      (data[offset + 1]! << 8) |
      (data[offset + 2]! << 16) |
      (data[offset + 3]! << 24)) >>>
    0
  );
}

function put16(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
}

function put32(target: Uint8Array, offset: number, value: number): void {
  put16(target, offset, value & 0xffff);
  put16(target, offset + 2, (value >>> 16) & 0xffff);
}

function decodeName(bytes: Uint8Array): PortabilityResult<string> {
  for (const byte of bytes) {
    if (byte < 0x20 || byte === 0x7f) {
      return portabilityFailure('unsafe-path', { detail: 'control' });
    }
  }
  let text = '';
  let index = 0;
  while (index < bytes.length) {
    const first = bytes[index]!;
    index += 1;
    if (first < 0x80) {
      text += String.fromCharCode(first);
      continue;
    }
    let codePoint: number;
    let continuation: number;
    let min: number;
    if ((first & 0xe0) === 0xc0) {
      codePoint = first & 0x1f;
      continuation = 1;
      min = 0x80;
    } else if ((first & 0xf0) === 0xe0) {
      codePoint = first & 0x0f;
      continuation = 2;
      min = 0x800;
    } else if ((first & 0xf8) === 0xf0) {
      codePoint = first & 0x07;
      continuation = 3;
      min = 0x10000;
    } else {
      return portabilityFailure('damaged-archive', { detail: 'name-encoding' });
    }
    if (index + continuation > bytes.length) {
      return portabilityFailure('damaged-archive', { detail: 'name-encoding' });
    }
    for (let offset = 0; offset < continuation; offset += 1) {
      const next = bytes[index]!;
      index += 1;
      if ((next & 0xc0) !== 0x80) {
        return portabilityFailure('damaged-archive', { detail: 'name-encoding' });
      }
      codePoint = (codePoint << 6) | (next & 0x3f);
    }
    if (codePoint < min || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      return portabilityFailure('damaged-archive', { detail: 'name-encoding' });
    }
    text += String.fromCodePoint(codePoint);
  }
  return { ok: true, value: text };
}

interface CentralEntry {
  readonly name: string;
  readonly nameBytes: Uint8Array;
  readonly flags: number;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localOffset: number;
}

function findEndOfCentralDirectory(data: Uint8Array): PortabilityResult<number> {
  if (data.length < 22) {
    return portabilityFailure('damaged-archive', { detail: 'short' });
  }
  const lowest = Math.max(0, data.length - 22 - 65535);
  for (let offset = data.length - 22; offset >= lowest; offset -= 1) {
    if (read32(data, offset) !== EOCD_SIGNATURE) {
      continue;
    }
    const commentLength = read16(data, offset + 20);
    if (offset + 22 + commentLength === data.length) {
      return { ok: true, value: offset };
    }
  }
  return portabilityFailure('damaged-archive', { detail: 'eocd' });
}

function readCentralEntries(
  data: Uint8Array,
  limits: ArchiveLimits,
  eocdOffset: number,
): PortabilityResult<{ entries: readonly CentralEntry[]; centralOffset: number }> {
  const diskNumber = read16(data, eocdOffset + 4);
  const centralDisk = read16(data, eocdOffset + 6);
  const entriesOnDisk = read16(data, eocdOffset + 8);
  const totalEntries = read16(data, eocdOffset + 10);
  const centralSize = read32(data, eocdOffset + 12);
  const centralOffset = read32(data, eocdOffset + 16);
  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== totalEntries) {
    return portabilityFailure('damaged-archive', { detail: 'multi-disk' });
  }
  if (
    totalEntries === MAX_ENTRY_COUNT_FIELD ||
    centralSize === MAX_UINT32 ||
    centralOffset === MAX_UINT32
  ) {
    return portabilityFailure('damaged-archive', { detail: 'zip64' });
  }
  if (totalEntries > limits.maxEntries) {
    return portabilityFailure('entry-count-exceeded');
  }
  if (centralOffset + centralSize > eocdOffset || centralOffset > eocdOffset) {
    return portabilityFailure('damaged-archive', { detail: 'central-bounds' });
  }
  if (eocdOffset >= 20 && read32(data, eocdOffset - 20) === ZIP64_LOCATOR_SIGNATURE) {
    return portabilityFailure('damaged-archive', { detail: 'zip64' });
  }

  const entries: CentralEntry[] = [];
  let cursor = centralOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > centralOffset + centralSize) {
      return portabilityFailure('damaged-archive', { detail: 'central-entry' });
    }
    if (read32(data, cursor) !== CENTRAL_SIGNATURE) {
      return portabilityFailure('damaged-archive', { detail: 'central-signature' });
    }
    const flags = read16(data, cursor + 8);
    const method = read16(data, cursor + 10);
    const crc = read32(data, cursor + 16);
    const compressedSize = read32(data, cursor + 20);
    const uncompressedSize = read32(data, cursor + 24);
    const nameLength = read16(data, cursor + 28);
    const extraLength = read16(data, cursor + 30);
    const commentLength = read16(data, cursor + 32);
    const diskStart = read16(data, cursor + 34);
    const externalAttrs = read32(data, cursor + 38);
    const localOffset = read32(data, cursor + 42);
    if (diskStart !== 0 || localOffset === MAX_UINT32) {
      return portabilityFailure('damaged-archive', { detail: 'zip64' });
    }
    if (compressedSize === MAX_UINT32 || uncompressedSize === MAX_UINT32) {
      return portabilityFailure('damaged-archive', { detail: 'zip64' });
    }
    if ((flags & ENCRYPTED_FLAG) !== 0 || (flags & STRONG_ENCRYPTION_FLAG) !== 0) {
      return portabilityFailure('encrypted-entry');
    }
    if (method !== 0 && method !== 8) {
      return portabilityFailure('unsupported-compression');
    }
    const nameStart = cursor + 46;
    const extraStart = nameStart + nameLength;
    const next = extraStart + extraLength + commentLength;
    if (next > centralOffset + centralSize) {
      return portabilityFailure('damaged-archive', { detail: 'central-entry-bounds' });
    }
    const nameBytes = data.subarray(nameStart, extraStart);
    const name = decodeName(nameBytes);
    if (!name.ok) {
      return name;
    }
    const isDirectory = name.value.endsWith('/');
    const unixMode = (externalAttrs >>> 16) & 0xf000;
    if (isDirectory || unixMode === 0xa000) {
      return portabilityFailure('damaged-archive', { detail: 'unsupported-entry-type' });
    }
    entries.push({
      name: name.value,
      nameBytes: nameBytes.slice(),
      flags,
      method,
      crc,
      compressedSize,
      uncompressedSize,
      localOffset,
    });
    cursor = next;
  }
  if (cursor !== centralOffset + centralSize) {
    return portabilityFailure('damaged-archive', { detail: 'central-size' });
  }
  return { ok: true, value: { entries, centralOffset } };
}

interface ExtractedEntry {
  readonly entry: ArchiveEntry;
  readonly range: readonly [number, number];
}

function extractEntry(
  data: Uint8Array,
  central: CentralEntry,
  centralOffset: number,
  limits: ArchiveLimits,
): PortabilityResult<ExtractedEntry> {
  const offset = central.localOffset;
  if (offset + 30 > centralOffset) {
    return portabilityFailure('damaged-archive', { detail: 'local-bounds' });
  }
  if (read32(data, offset) !== LOCAL_SIGNATURE) {
    return portabilityFailure('damaged-archive', { detail: 'local-signature' });
  }
  const localFlags = read16(data, offset + 6);
  const localMethod = read16(data, offset + 8);
  const localCrc = read32(data, offset + 14);
  const localCompressed = read32(data, offset + 18);
  const localUncompressed = read32(data, offset + 22);
  const nameLength = read16(data, offset + 26);
  const extraLength = read16(data, offset + 28);
  if ((localFlags & ENCRYPTED_FLAG) !== 0 || (localFlags & STRONG_ENCRYPTION_FLAG) !== 0) {
    return portabilityFailure('encrypted-entry');
  }
  if (localMethod !== central.method) {
    return portabilityFailure('damaged-archive', { detail: 'method-mismatch' });
  }
  if (nameLength !== central.nameBytes.length || extraLength > 65535) {
    return portabilityFailure('damaged-archive', { detail: 'local-name' });
  }
  const nameStart = offset + 30;
  const extraStart = nameStart + nameLength;
  const dataStart = extraStart + extraLength;
  if (dataStart > centralOffset) {
    return portabilityFailure('damaged-archive', { detail: 'local-bounds' });
  }
  const localName = data.subarray(nameStart, extraStart);
  if (localName.length !== central.nameBytes.length) {
    return portabilityFailure('damaged-archive', { detail: 'name-mismatch' });
  }
  for (let index = 0; index < localName.length; index += 1) {
    if (localName[index] !== central.nameBytes[index]) {
      return portabilityFailure('damaged-archive', { detail: 'name-mismatch' });
    }
  }
  if ((central.flags & DATA_DESCRIPTOR_FLAG) === 0) {
    if (
      localCrc !== central.crc ||
      localCompressed !== central.compressedSize ||
      localUncompressed !== central.uncompressedSize
    ) {
      return portabilityFailure('damaged-archive', { detail: 'local-size-mismatch' });
    }
  } else if (!(
    (localCrc === 0 || localCrc === central.crc) &&
    (localCompressed === 0 || localCompressed === central.compressedSize) &&
    (localUncompressed === 0 || localUncompressed === central.uncompressedSize)
  )) {
    return portabilityFailure('damaged-archive', { detail: 'local-size-mismatch' });
  }
  if (central.compressedSize > limits.maxCompressedBytes) {
    return portabilityFailure('archive-too-large');
  }
  if (central.uncompressedSize > limits.maxEntryBytes) {
    return portabilityFailure('entry-too-large', { path: central.name });
  }
  if (central.uncompressedSize > limits.maxUncompressedBytes) {
    return portabilityFailure('archive-too-large');
  }
  if (
    central.uncompressedSize > 0 &&
    (central.compressedSize === 0 ||
      central.uncompressedSize > central.compressedSize * limits.maxCompressionRatio)
  ) {
    return portabilityFailure('compression-ratio-exceeded', { path: central.name });
  }
  const dataEnd = dataStart + central.compressedSize;
  if (dataEnd > centralOffset || dataEnd > data.length) {
    return portabilityFailure('damaged-archive', { detail: 'data-bounds' });
  }
  const compressed = data.subarray(dataStart, dataEnd);
  let bytes: Uint8Array;
  if (central.method === 0) {
    if (central.compressedSize !== central.uncompressedSize) {
      return portabilityFailure('damaged-archive', { detail: 'store-size' });
    }
    bytes = compressed.slice();
  } else {
    try {
      const out = inflateSync(compressed, { out: new Uint8Array(central.uncompressedSize) });
      if (out.length !== central.uncompressedSize) {
        return portabilityFailure('damaged-archive', { detail: 'inflate-size' });
      }
      bytes = out;
    } catch {
      return portabilityFailure('damaged-archive', { detail: 'inflate' });
    }
  }
  if (crc32(bytes) !== central.crc) {
    return portabilityFailure('damaged-archive', { path: central.name, detail: 'crc' });
  }
  return {
    ok: true,
    value: { entry: { path: central.name, bytes }, range: [offset, dataEnd] },
  };
}

/** Read and strictly validate bounded ZIP bytes into logical archive entries. */
export function readArchive(
  bytes: Uint8Array,
  limitOverrides?: Partial<ArchiveLimits>,
): PortabilityResult<readonly ArchiveEntry[]> {
  if (!(bytes instanceof Uint8Array)) {
    return portabilityFailure('invalid-format');
  }
  const limits = resolveArchiveLimits(limitOverrides);
  if (bytes.length > limits.maxCompressedBytes) {
    return portabilityFailure('archive-too-large');
  }
  const eocd = findEndOfCentralDirectory(bytes);
  if (!eocd.ok) {
    return eocd;
  }
  const central = readCentralEntries(bytes, limits, eocd.value);
  if (!central.ok) {
    return central;
  }
  // Pre-validate paths, sizes, totals and ratios from the central directory
  // before raw-inflating any entry, so a deflate bomb is refused up front.
  let totalCompressed = 0;
  let totalUncompressed = 0;
  for (const centralEntry of central.value.entries) {
    const path = validateArchivePath(centralEntry.name, limits);
    if (!path.ok) {
      return path;
    }
    if (centralEntry.compressedSize > limits.maxCompressedBytes) {
      return portabilityFailure('archive-too-large');
    }
    if (centralEntry.uncompressedSize > limits.maxEntryBytes) {
      return portabilityFailure('entry-too-large', { path: centralEntry.name });
    }
    if (centralEntry.uncompressedSize > limits.maxUncompressedBytes) {
      return portabilityFailure('archive-too-large');
    }
    if (
      centralEntry.uncompressedSize > 0 &&
      (centralEntry.compressedSize === 0 ||
        centralEntry.uncompressedSize > centralEntry.compressedSize * limits.maxCompressionRatio)
    ) {
      return portabilityFailure('compression-ratio-exceeded', { path: centralEntry.name });
    }
    totalCompressed += centralEntry.compressedSize;
    totalUncompressed += centralEntry.uncompressedSize;
    if (
      totalCompressed > limits.maxCompressedBytes ||
      totalUncompressed > limits.maxUncompressedBytes
    ) {
      return portabilityFailure('archive-too-large');
    }
    if (
      totalUncompressed > 0 &&
      (totalCompressed === 0 || totalUncompressed > totalCompressed * limits.maxCompressionRatio)
    ) {
      return portabilityFailure('compression-ratio-exceeded');
    }
  }
  const entries: ArchiveEntry[] = [];
  const ranges: [number, number][] = [];
  for (const centralEntry of central.value.entries) {
    const extracted = extractEntry(bytes, centralEntry, central.value.centralOffset, limits);
    if (!extracted.ok) {
      return extracted;
    }
    const [dataStart, dataEnd] = extracted.value.range;
    for (const [start, end] of ranges) {
      if (dataStart < end && dataEnd > start) {
        return portabilityFailure('damaged-archive', { detail: 'overlap' });
      }
    }
    ranges.push([dataStart, dataEnd]);
    entries.push(extracted.value.entry);
  }
  const validated = validateArchiveEntries(entries, limits);
  if (!validated.ok) {
    return validated;
  }
  const uncompressed = validateUncompressedEntries(entries, limits);
  if (!uncompressed.ok) {
    return uncompressed;
  }
  return {
    ok: true,
    value: [...entries].sort((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    ),
  };
}

interface PreparedEntry {
  readonly path: string;
  readonly nameBytes: Uint8Array;
  readonly crc: number;
  readonly method: number;
  readonly compressed: Uint8Array;
  readonly uncompressedSize: number;
}

function encodePath(name: string): Uint8Array {
  const bytes: number[] = [];
  for (let index = 0; index < name.length; index += 1) {
    let code = name.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = name.charCodeAt(index + 1);
      code =
        next >= 0xdc00 && next <= 0xdfff
          ? 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
          : 0xfffd;
      if (next >= 0xdc00 && next <= 0xdfff) {
        index += 1;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      code = 0xfffd;
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

/** Write deterministic, bounded ZIP bytes from logical entries. */
export function writeArchive(
  entries: readonly ArchiveEntry[],
  limitOverrides?: Partial<ArchiveLimits>,
): PortabilityResult<Uint8Array> {
  const limits = resolveArchiveLimits(limitOverrides);
  const validated = validateArchiveEntries(entries, limits);
  if (!validated.ok) {
    return validated;
  }
  const uncompressedCheck = validateUncompressedEntries(entries, limits);
  if (!uncompressedCheck.ok) {
    return uncompressedCheck;
  }
  const sorted = [...entries].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  const prepared: PreparedEntry[] = [];
  let totalCompressed = 0;
  let totalUncompressed = 0;
  for (const entry of sorted) {
    const nameBytes = encodePath(entry.path);
    if (nameBytes.length > MAX_LOCAL_NAME_BYTES) {
      return portabilityFailure('unsafe-path', { path: entry.path, detail: 'length' });
    }
    let method = 0;
    let compressed = entry.bytes.slice();
    if (entry.bytes.length > 0) {
      try {
        const deflated = deflateSync(entry.bytes, { level: 6 });
        if (deflated.length < entry.bytes.length) {
          method = 8;
          compressed = deflated;
        }
      } catch {
        return portabilityFailure('serialization-failed');
      }
    }
    if (compressed.length > limits.maxCompressedBytes) {
      return portabilityFailure('archive-too-large');
    }
    totalCompressed += compressed.length;
    totalUncompressed += entry.bytes.length;
    if (
      totalCompressed > limits.maxCompressedBytes ||
      totalUncompressed > limits.maxUncompressedBytes
    ) {
      return portabilityFailure('archive-too-large');
    }
    if (
      entry.bytes.length > 0 &&
      (compressed.length === 0 ||
        entry.bytes.length > compressed.length * limits.maxCompressionRatio)
    ) {
      return portabilityFailure('compression-ratio-exceeded', { path: entry.path });
    }
    prepared.push({
      path: entry.path,
      nameBytes,
      crc: crc32(entry.bytes),
      method,
      compressed,
      uncompressedSize: entry.bytes.length,
    });
  }
  if (
    totalUncompressed > 0 &&
    (totalCompressed === 0 || totalUncompressed > totalCompressed * limits.maxCompressionRatio)
  ) {
    return portabilityFailure('compression-ratio-exceeded');
  }
  if (prepared.length > MAX_ENTRY_COUNT_FIELD) {
    return portabilityFailure('entry-count-exceeded');
  }

  let localSize = 0;
  let centralSize = 0;
  for (const entry of prepared) {
    localSize += 30 + entry.nameBytes.length + entry.compressed.length;
    centralSize += 46 + entry.nameBytes.length;
  }
  const totalSize = localSize + centralSize + 22;
  if (totalSize > limits.maxCompressedBytes) {
    return portabilityFailure('archive-too-large');
  }
  const output = new Uint8Array(totalSize);
  let localOffset = 0;
  let centralOffset = localSize;
  for (const entry of prepared) {
    put32(output, localOffset, LOCAL_SIGNATURE);
    put16(output, localOffset + 4, 20);
    put16(output, localOffset + 6, UTF8_FLAG);
    put16(output, localOffset + 8, entry.method);
    put16(output, localOffset + 10, FIXED_DOS_TIME);
    put16(output, localOffset + 12, FIXED_DOS_DATE);
    put32(output, localOffset + 14, entry.crc);
    put32(output, localOffset + 18, entry.compressed.length);
    put32(output, localOffset + 22, entry.uncompressedSize);
    put16(output, localOffset + 26, entry.nameBytes.length);
    put16(output, localOffset + 28, 0);
    output.set(entry.nameBytes, localOffset + 30);
    output.set(entry.compressed, localOffset + 30 + entry.nameBytes.length);

    put32(output, centralOffset, CENTRAL_SIGNATURE);
    put16(output, centralOffset + 4, 20);
    put16(output, centralOffset + 6, 20);
    put16(output, centralOffset + 8, UTF8_FLAG);
    put16(output, centralOffset + 10, entry.method);
    put16(output, centralOffset + 12, FIXED_DOS_TIME);
    put16(output, centralOffset + 14, FIXED_DOS_DATE);
    put32(output, centralOffset + 16, entry.crc);
    put32(output, centralOffset + 20, entry.compressed.length);
    put32(output, centralOffset + 24, entry.uncompressedSize);
    put16(output, centralOffset + 28, entry.nameBytes.length);
    put16(output, centralOffset + 30, 0);
    put16(output, centralOffset + 32, 0);
    put16(output, centralOffset + 34, 0);
    put16(output, centralOffset + 36, 0);
    put32(output, centralOffset + 38, 0);
    put32(output, centralOffset + 42, localOffset);
    output.set(entry.nameBytes, centralOffset + 46);

    localOffset += 30 + entry.nameBytes.length + entry.compressed.length;
    centralOffset += 46 + entry.nameBytes.length;
  }
  put32(output, centralOffset, EOCD_SIGNATURE);
  put16(output, centralOffset + 4, 0);
  put16(output, centralOffset + 6, 0);
  put16(output, centralOffset + 8, prepared.length);
  put16(output, centralOffset + 10, prepared.length);
  put32(output, centralOffset + 12, centralSize);
  put32(output, centralOffset + 16, localSize);
  put16(output, centralOffset + 20, 0);
  return { ok: true, value: output };
}

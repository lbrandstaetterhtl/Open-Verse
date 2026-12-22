// SEC-017: videos are parsed, not only recognised by their first bytes, and their metadata is removed.
//
// Without ffmpeg in the image, this is done in plain TypeScript on the container structure:
// - MP4 (ISO base media): the boxes must tile the whole file, "ftyp" first, one "moov", media data present, at
//   least one video or audio track. Metadata boxes (udta: ©xyz GPS, ©mak/©mod device; meta: Apple
//   location/keys; uuid: XMP) are overwritten in place with a "free" box of the same size, so no chunk offset
//   changes. Creation/modification times in mvhd/tkhd/mdhd are zeroed. Timed metadata tracks (handler "meta",
//   e.g. GoPro GPS telemetry, Apple "mebx") cannot be removed without re-muxing: such videos are rejected.
// - WebM (Matroska): EBML header with DocType "webm", one Segment, only known Segment-level elements, Tracks
//   present, every element inside its parent. Tags, Attachments and Chapters and the Title / DateUTC of Info are
//   overwritten in place with Void elements of the same size. Metadata tracks (TrackType 0x21) are rejected.
// Anything that does not parse (a header followed by HTML or any other payload) is rejected.
import fs from "node:fs";

export class VideoRejectedError extends Error {
  constructor(public code: "INVALID_VIDEO" | "VIDEO_METADATA_TRACK", message: string) {
    super(message);
    this.name = "VideoRejectedError";
  }
}

const invalid = (why: string) => new VideoRejectedError("INVALID_VIDEO", why);

// ------------------------------------------------------------------------------------------------- MP4

interface Box {
  type: string;
  start: number;
  headerLen: number;
  end: number;
}

function* boxes(buf: Buffer, start: number, end: number, topLevel: boolean): Generator<Box> {
  let pos = start;
  while (pos < end) {
    if (end - pos < 8) throw invalid(`truncated box header at ${pos}`);
    let size = buf.readUInt32BE(pos);
    const typeBytes = buf.subarray(pos + 4, pos + 8);
    if (!typeBytes.every((b) => (b >= 0x20 && b <= 0x7e) || b === 0xa9)) throw invalid(`invalid box type at ${pos}`);
    const type = typeBytes.toString("latin1");
    let headerLen = 8;
    if (size === 1) {
      if (end - pos < 16) throw invalid(`truncated large box at ${pos}`);
      const large = buf.readBigUInt64BE(pos + 8);
      if (large > BigInt(end - pos)) throw invalid(`box ${type} larger than its parent`);
      size = Number(large);
      headerLen = 16;
    } else if (size === 0) {
      if (!topLevel) throw invalid(`open-ended box ${type} inside a container`);
      size = end - pos;
    }
    if (size < headerLen || pos + size > end) throw invalid(`box ${type} has an invalid size`);
    if (type === "uuid") headerLen += 16;
    if (headerLen > size) throw invalid(`box ${type} too small`);
    yield { type, start: pos, headerLen, end: pos + size };
    pos += size;
  }
}

/** Replaces a box by a "free" box of the same size (content zeroed). */
function freeBox(buf: Buffer, box: Box) {
  buf.write("free", box.start + 4, "latin1");
  // a former uuid box: its 16-byte user type becomes part of the zeroed payload
  buf.fill(0, box.start + (box.type === "uuid" ? box.headerLen - 16 : box.headerLen), box.end);
}

const MP4_TOP_LEVEL = new Set(["ftyp", "moov", "mdat", "moof", "mfra", "styp", "sidx", "ssix", "prft", "free", "skip", "wide", "pdin"]);
const MP4_CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts", "dinf", "mvex", "moof", "traf", "mfra"]);
const MP4_METADATA = new Set(["udta", "meta", "uuid", "XMP_", "ilst"]);
const MP4_TIMES = new Set(["mvhd", "tkhd", "mdhd"]);

interface Mp4Scan {
  tracks: number;
  avTracks: number;
}

function zeroTimes(buf: Buffer, box: Box) {
  const p = box.start + box.headerLen;
  if (box.end - p < 4) throw invalid(`${box.type} too short`);
  const version = buf[p];
  const width = version === 1 ? 8 : 4;
  if (box.end - p < 4 + 2 * width) throw invalid(`${box.type} too short`);
  buf.fill(0, p + 4, p + 4 + 2 * width); // creation_time, modification_time
}

function scanMp4Container(buf: Buffer, parent: Box, scan: Mp4Scan) {
  for (const box of Array.from(boxes(buf, parent.start + parent.headerLen, parent.end, false))) {
    if (MP4_METADATA.has(box.type)) {
      freeBox(buf, box);
    } else if (MP4_TIMES.has(box.type)) {
      zeroTimes(buf, box);
    } else if (box.type === "hdlr" && parent.type === "mdia") {
      const p = box.start + box.headerLen;
      if (box.end - p < 12) throw invalid("hdlr too short");
      const handler = buf.toString("latin1", p + 8, p + 12);
      scan.tracks++;
      if (handler === "vide" || handler === "soun") scan.avTracks++;
      if (handler === "meta") throw new VideoRejectedError("VIDEO_METADATA_TRACK", "timed metadata track");
    } else if (MP4_CONTAINERS.has(box.type)) {
      scanMp4Container(buf, box, scan);
    }
  }
}

export function sanitizeMp4(buf: Buffer): void {
  const top = Array.from(boxes(buf, 0, buf.length, true));
  if (top.length === 0 || top[0].type !== "ftyp") throw invalid("no ftyp box at the start");
  if (top.filter((b) => b.type === "ftyp").length !== 1) throw invalid("more than one ftyp box");
  const moov = top.filter((b) => b.type === "moov");
  if (moov.length !== 1) throw invalid("not exactly one moov box");
  if (!top.some((b) => b.type === "mdat")) throw invalid("no media data");
  const scan: Mp4Scan = { tracks: 0, avTracks: 0 };
  for (const box of top) {
    if (!MP4_TOP_LEVEL.has(box.type)) freeBox(buf, box); // meta, uuid (XMP) and unknown boxes
    else if (MP4_CONTAINERS.has(box.type)) scanMp4Container(buf, box, scan);
  }
  if (scan.avTracks === 0) throw invalid("no video or audio track");
}

// ------------------------------------------------------------------------------------------------ WebM

interface Element {
  id: number;
  start: number;
  dataStart: number;
  /** -1 = unknown size */
  size: number;
}

function readElement(buf: Buffer, pos: number, end: number): Element {
  if (pos >= end) throw invalid("truncated element");
  const first = buf[pos];
  const idLen = first & 0x80 ? 1 : first & 0x40 ? 2 : first & 0x20 ? 3 : first & 0x10 ? 4 : 0;
  if (!idLen || pos + idLen > end) throw invalid(`invalid element id at ${pos}`);
  let id = 0;
  for (let i = 0; i < idLen; i++) id = id * 256 + buf[pos + i];
  const s = pos + idLen;
  if (s >= end) throw invalid("truncated element size");
  const sb = buf[s];
  let sizeLen = 0;
  for (let i = 0; i < 8; i++) {
    if (sb & (0x80 >> i)) {
      sizeLen = i + 1;
      break;
    }
  }
  if (!sizeLen || s + sizeLen > end) throw invalid(`invalid element size at ${s}`);
  let size = sb & (0xff >> sizeLen);
  let allOnes = size === 0xff >> sizeLen;
  for (let i = 1; i < sizeLen; i++) {
    size = size * 256 + buf[s + i];
    if (buf[s + i] !== 0xff) allOnes = false;
  }
  const dataStart = s + sizeLen;
  if (allOnes) return { id, start: pos, dataStart, size: -1 };
  if (dataStart + size > end) throw invalid(`element 0x${id.toString(16)} exceeds its parent`);
  return { id, start: pos, dataStart, size };
}

/** Overwrites [start, end) with one Void element (0xEC) of exactly that length. */
function voidRange(buf: Buffer, start: number, end: number) {
  const total = end - start;
  if (total < 2) throw invalid("element too small to remove");
  const sizeLen = Math.min(8, total - 1);
  const payload = total - 1 - sizeLen;
  buf.fill(0, start, end);
  buf[start] = 0xec;
  // size as a big-endian vint of sizeLen bytes (marker bit + payload)
  let value = payload;
  for (let i = sizeLen - 1; i >= 1; i--) {
    buf[start + 1 + i] = value % 256;
    value = Math.floor(value / 256);
  }
  if (value >= 0x80 >> (sizeLen - 1)) throw invalid("element too large to remove");
  buf[start + 1] = (0x80 >> (sizeLen - 1)) | value;
}

const EBML = 0x1a45dfa3;
const DOC_TYPE = 0x4282;
const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const INFO = 0x1549a966;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const TRACK_TYPE = 0x83;
const VOID = 0xec;
const SEGMENT_CHILDREN = new Set([0x114d9b74, INFO, TRACKS, CLUSTER, 0x1c53bb6b, 0x1254c367, 0x1941a469, 0x1043a770, VOID, 0xbf]);
const SEGMENT_METADATA = new Set([0x1254c367 /* Tags */, 0x1941a469 /* Attachments */, 0x1043a770 /* Chapters */]);
const INFO_METADATA = new Set([0x7ba9 /* Title */, 0x4461 /* DateUTC */]);
const CLUSTER_CHILDREN = new Set([0xe7, 0x5854, 0xa7, 0xab, 0xa3, 0xa0, 0xaf, VOID, 0xbf]);

function children(buf: Buffer, parent: Element): Element[] {
  if (parent.size < 0) throw invalid("unknown size where a size is required");
  const end = parent.dataStart + parent.size;
  const list: Element[] = [];
  for (let pos = parent.dataStart; pos < end; ) {
    const el = readElement(buf, pos, end);
    if (el.size < 0) throw invalid("unknown size inside a sized element");
    list.push(el);
    pos = el.dataStart + el.size;
  }
  return list;
}

/** End of a Cluster with unknown size: where the next Segment-level element starts. */
function clusterEnd(buf: Buffer, cluster: Element, segmentEnd: number): number {
  let pos = cluster.dataStart;
  while (pos < segmentEnd) {
    const el = readElement(buf, pos, segmentEnd);
    if (!CLUSTER_CHILDREN.has(el.id)) {
      if (SEGMENT_CHILDREN.has(el.id)) return pos;
      throw invalid(`unexpected element 0x${el.id.toString(16)} in a cluster`);
    }
    if (el.size < 0) throw invalid("unknown size inside a cluster");
    pos = el.dataStart + el.size;
  }
  return segmentEnd;
}

export function sanitizeWebm(buf: Buffer): void {
  const header = readElement(buf, 0, buf.length);
  if (header.id !== EBML || header.size < 0) throw invalid("no EBML header");
  const docType = children(buf, header).find((e) => e.id === DOC_TYPE);
  if (!docType || buf.toString("latin1", docType.dataStart, docType.dataStart + docType.size).replace(/\0+$/, "") !== "webm") {
    throw invalid("DocType is not webm");
  }
  const segment = readElement(buf, header.dataStart + header.size, buf.length);
  if (segment.id !== SEGMENT) throw invalid("no Segment after the EBML header");
  const segmentEnd = segment.size < 0 ? buf.length : segment.dataStart + segment.size;
  // After the Segment only Void padding may follow
  for (let pos = segmentEnd; pos < buf.length; ) {
    const el = readElement(buf, pos, buf.length);
    if (el.id !== VOID || el.size < 0) throw invalid("data after the Segment");
    pos = el.dataStart + el.size;
  }

  let tracks = 0;
  let avTracks = 0;
  for (let pos = segment.dataStart; pos < segmentEnd; ) {
    const el = readElement(buf, pos, segmentEnd);
    if (!SEGMENT_CHILDREN.has(el.id)) throw invalid(`unknown Segment element 0x${el.id.toString(16)}`);
    let end: number;
    if (el.size < 0) {
      if (el.id !== CLUSTER) throw invalid("unknown size outside a cluster");
      end = clusterEnd(buf, el, segmentEnd);
    } else {
      end = el.dataStart + el.size;
    }
    if (SEGMENT_METADATA.has(el.id)) {
      voidRange(buf, el.start, end);
    } else if (el.id === INFO) {
      for (const c of children(buf, el)) if (INFO_METADATA.has(c.id)) voidRange(buf, c.start, c.dataStart + c.size);
    } else if (el.id === TRACKS) {
      for (const entry of children(buf, el)) {
        if (entry.id !== TRACK_ENTRY) continue;
        tracks++;
        const typeEl = children(buf, entry).find((c) => c.id === TRACK_TYPE);
        const type = typeEl && typeEl.size > 0 ? buf.readUIntBE(typeEl.dataStart, Math.min(typeEl.size, 6)) : 0;
        if (type === 0x21) throw new VideoRejectedError("VIDEO_METADATA_TRACK", "metadata track");
        if (type === 1 || type === 2) avTracks++;
      }
    }
    pos = end;
  }
  if (tracks === 0 || avTracks === 0) throw invalid("no video or audio track");
}

// ------------------------------------------------------------------------------------------------ files

/**
 * Validates an uploaded video (by its MIME type, which the upload already bound to the file extension) and
 * removes its metadata in place. Throws VideoRejectedError.
 */
export async function sanitizeVideo(filepath: string, mimetype: string): Promise<void> {
  const buf = await fs.promises.readFile(filepath);
  try {
    if (mimetype === "video/mp4") sanitizeMp4(buf);
    else if (mimetype === "video/webm") sanitizeWebm(buf);
    else throw invalid(`unsupported video type ${mimetype}`);
  } catch (error) {
    if (error instanceof VideoRejectedError) throw error;
    // Buffer reads outside the data (RangeError) mean a broken file
    throw invalid(`unreadable container: ${(error as Error).message}`);
  }
  const tmp = `${filepath}.sanitized`;
  try {
    await fs.promises.writeFile(tmp, buf);
    await fs.promises.rename(tmp, filepath);
  } catch (error) {
    await fs.promises.unlink(tmp).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "ENOENT") console.error("[sanitizeVideo] could not remove", tmp, err);
    });
    throw error;
  }
}

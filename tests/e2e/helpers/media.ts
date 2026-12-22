// Small but structurally valid video files for upload tests (SEC-017: the server parses the container).

function box(type: string, ...payload: Buffer[]): Buffer {
  const body = Buffer.concat(payload);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
}

function fullBox(type: string, version: number, payload: Buffer): Buffer {
  return box(type, Buffer.from([version, 0, 0, 0]), payload);
}

/** 32-bit "seconds since 1904" a real camera would write. */
const CAMERA_TIME = 0xdeadbeef;

function timesV0(rest: number): Buffer {
  const b = Buffer.alloc(8 + rest);
  b.writeUInt32BE(CAMERA_TIME, 0);
  b.writeUInt32BE(CAMERA_TIME, 4);
  return b;
}

export interface Mp4Options {
  /** ISO 6709 location in moov/udta/©xyz (like a phone writes it) */
  gps?: string;
  /** handler of the only track: "vide" (default) or e.g. "meta" for a timed metadata track */
  handler?: string;
}

export function mp4(opts: Mp4Options = {}): Buffer {
  const handler = opts.handler ?? "vide";
  const hdlrPayload = Buffer.concat([Buffer.alloc(4), Buffer.from(handler, "latin1"), Buffer.alloc(12), Buffer.from("VideoHandler\0")]);
  const stbl = box(
    "stbl",
    fullBox("stsd", 0, Buffer.alloc(4)),
    fullBox("stts", 0, Buffer.alloc(4)),
    fullBox("stsc", 0, Buffer.alloc(4)),
    fullBox("stsz", 0, Buffer.alloc(8)),
    fullBox("stco", 0, Buffer.alloc(4)),
  );
  const trak = box(
    "trak",
    fullBox("tkhd", 0, timesV0(72)),
    box("mdia", fullBox("mdhd", 0, timesV0(12)), fullBox("hdlr", 0, hdlrPayload), box("minf", fullBox("vmhd", 0, Buffer.alloc(8)), stbl)),
  );
  const moovParts = [fullBox("mvhd", 0, timesV0(88)), trak];
  if (opts.gps) {
    const text = Buffer.from(opts.gps, "latin1");
    const xyzHead = Buffer.alloc(4);
    xyzHead.writeUInt16BE(text.length, 0);
    xyzHead.writeUInt16BE(0x15c7, 2);
    moovParts.push(box("udta", box("\u00a9xyz", xyzHead, text)));
  }
  return Buffer.concat([
    box("ftyp", Buffer.from("isom", "latin1"), Buffer.from([0, 0, 2, 0]), Buffer.from("isomiso2mp41", "latin1")),
    box("moov", ...moovParts),
    box("mdat", Buffer.alloc(256, 0x11)),
  ]);
}

function el(idHex: string, ...payload: Buffer[]): Buffer {
  const body = Buffer.concat(payload);
  const size = Buffer.alloc(8);
  size[0] = 0x01; // 8-byte size vint
  size.writeUIntBE(body.length, 2, 6);
  return Buffer.concat([Buffer.from(idHex, "hex"), size, body]);
}

const uint = (n: number) => Buffer.from([n]);
const str = (s: string) => Buffer.from(s, "latin1");

export interface WebmOptions {
  /** Text in a Tags element (Matroska tags can carry e.g. a recording location) */
  tag?: string;
  /** Title in Info */
  title?: string;
  /** TrackType of the only track (1 = video, 0x21 = metadata) */
  trackType?: number;
}

export function webm(opts: WebmOptions = {}): Buffer {
  const header = el("1a45dfa3", el("4286", uint(1)), el("42f7", uint(1)), el("4282", str("webm")));
  const info = el(
    "1549a966",
    el("2ad7b1", Buffer.from([0x0f, 0x42, 0x40])),
    el("4d80", str("e2e")),
    el("5741", str("e2e")),
    ...(opts.title ? [el("7ba9", str(opts.title))] : []),
  );
  const tracks = el("1654ae6b", el("ae", el("d7", uint(1)), el("83", uint(opts.trackType ?? 1)), el("86", str("V_VP8"))));
  const tags = opts.tag ? [el("1254c367", el("7373", el("67c8", el("45a3", str("LOCATION")), el("4487", str(opts.tag)))))] : [];
  const cluster = el("1f43b675", el("e7", uint(0)), el("a3", Buffer.from([0x81, 0, 0, 0x80]), Buffer.alloc(64, 0x22)));
  return Buffer.concat([header, el("18538067", info, tracks, ...tags, cluster)]);
}

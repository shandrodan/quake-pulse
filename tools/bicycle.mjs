// Encoder for the BUSY Bar `.anim` format ("bicycle1").
//
// A JavaScript port of the firmware's own encoder, scripts/seq2anim.py, and of scripts/flipper/rle.py, in
// https://github.com/busy-app/busybar-firmware (format: lib/anim_file/anim_file_format.h). It keeps the Raw and
// RLE pixel encodings and every mask encoding; the QOI-like pixel encoding is left out (it is optional, the
// encoder only picks it when it is smaller).
//
// Frames come in as straight-alpha RGBA bytes (width × height × 4). Every frame is stored as the pixels that
// changed since the frame before; the first frame of every section is a keyframe, so a section plays on its own.

const MAX_BLOCKS_PER_BYTE = 127;
const RLE_BLOCK_THRESHOLD = 3;

const COLOR_MODES = { rgb888: 0, gray4: 1, argb8888: 2 };
const BYTES_PER_PIXEL = { rgb888: 3, argb8888: 4 };
const MASK = { FULLY_BLACK: 0, FULLY_WHITE: 1, RLE_FIRST_BLACK: 2, RLE_FIRST_WHITE: 3, BITMAP: 4 };
const PIXELS = { RAW: 0, RLE: 1 };

const blockEq = (a, i, j, n) => {
  for (let k = 0; k < n; k++) if (a[i + k] !== a[j + k]) return false;
  return true;
};

/** Whether pixel `o` (RGBA) is the same in both frames. */
const blockEq2 = (a, b, o) => a[o] === b[o] && a[o + 1] === b[o + 1] && a[o + 2] === b[o + 2] && a[o + 3] === b[o + 3];

/** scripts/flipper/rle.py compress(), compatible with lib/toolbox/rle_encode. */
export function rleCompress(source, blk) {
  let i = 0;
  const len = source.length;
  const dest = [];
  while (i < len) {
    let repeat = 0;
    for (let j = i; j < len; j += blk) {
      if (blockEq(source, j, i, blk)) repeat++;
      else break;
    }
    repeat = Math.min(repeat, MAX_BLOCKS_PER_BYTE);
    if (repeat === 0) break;
    if (repeat < RLE_BLOCK_THRESHOLD) {
      repeat = 0;
      let verbatim = 0;
      for (let j = i; j < len; j += blk) {
        if (j + 2 * blk <= len && blockEq(source, j, j + blk, blk)) {
          repeat++;
          if (repeat > RLE_BLOCK_THRESHOLD) break;
        } else {
          verbatim += 1 + repeat;
          repeat = 0;
        }
      }
      verbatim += repeat;
      verbatim = Math.min(verbatim, MAX_BLOCKS_PER_BYTE, (len - i) / blk);
      dest.push(0x80 | verbatim);
      for (let k = 0; k < verbatim * blk; k++) dest.push(source[i + k]);
      i += verbatim * blk;
    } else {
      dest.push(repeat);
      for (let k = 0; k < blk; k++) dest.push(source[i + k]);
      i += repeat * blk;
    }
  }
  return Uint8Array.from(dest);
}

export function rleDecompress(source, blk) {
  const out = [];
  let i = 0;
  while (i < source.length) {
    const op = source[i++];
    const n = op & 0x7f;
    if (op & 0x80) {
      for (let k = 0; k < n * blk; k++) out.push(source[i + k]);
      i += n * blk;
    } else {
      for (let r = 0; r < n; r++) for (let k = 0; k < blk; k++) out.push(source[i + k]);
      i += blk;
    }
  }
  return Uint8Array.from(out);
}

class BitQueue {
  constructor() {
    this.bytes = [];
    this.acc = 0;
    this.accLen = 0;
    this.total = 0;
  }
  push(bits, count) {
    for (let b = count - 1; b >= 0; b--) {
      this.acc = (this.acc << 1) | ((bits >> b) & 1);
      this.accLen++;
      this.total++;
      if (this.accLen === 8) {
        this.bytes.push(this.acc);
        this.acc = 0;
        this.accLen = 0;
      }
    }
  }
  serialize() {
    if (this.accLen > 0) this.bytes.push(this.acc << (8 - this.accLen));
    this.acc = 0;
    this.accLen = 0;
    return { data: Uint8Array.from(this.bytes), bits: this.total };
  }
}

/** seq2anim.py Frame.encode_mask(). */
function encodeMask(mask) {
  const runs = [];
  let value = mask[0];
  let run = 0;
  for (const px of mask) {
    if (px === value) run++;
    else {
      runs.push(run);
      value = px;
      run = 1;
    }
  }
  runs.push(run);
  if (runs.length === 1) {
    return { data: new Uint8Array(0), bits: 0, encoding: mask[0] ? MASK.FULLY_WHITE : MASK.FULLY_BLACK };
  }
  const q = new BitQueue();
  for (let length of runs) {
    if (length >= 7) {
      while (length >= 255) {
        q.push(7, 3);
        q.push(255, 8);
        length -= 255;
        q.push(0, 3);
      }
      q.push(7, 3);
      q.push(length, 8);
    } else q.push(length, 3);
  }
  const rle = q.serialize();
  if (rle.bits <= mask.length * 0.75) {
    return { ...rle, encoding: mask[0] ? MASK.RLE_FIRST_WHITE : MASK.RLE_FIRST_BLACK };
  }
  const bitmap = new Uint8Array(Math.ceil(mask.length / 8));
  mask.forEach((on, i) => {
    if (on) bitmap[i >> 3] |= 128 >> (i & 7);
  });
  return { data: bitmap, bits: mask.length, encoding: MASK.BITMAP };
}

/**
 * Encodes an animation.
 * @param {{width:number,height:number,fps:number,colorMode:"rgb888"|"argb8888",
 *          frames:Uint8Array[], sections:{name:string,start:number,end:number}[]}} anim
 * @returns {Uint8Array} the .anim file
 */
export function encodeAnim({ width, height, fps, colorMode, frames, sections }) {
  const bpp = BYTES_PER_PIXEL[colorMode];
  if (!bpp) throw new Error(`unsupported colour mode ${colorMode}`);
  const all = [{ name: "default", start: 0, end: frames.length - 1 }, ...sections];
  for (const s of all.slice(1)) {
    if (s.name === "default") throw new Error('section name "default" is reserved');
    if (s.start < 0 || s.end >= frames.length || s.start > s.end) throw new Error(`bad section ${s.name}`);
  }
  const keyframes = new Set(all.map((s) => s.start));
  const n = width * height;

  const encoded = [];
  let maxMask = 0;
  let maxPixels = 0;
  let last = null;
  frames.forEach((rgba, i) => {
    if (rgba.length !== n * 4) throw new Error(`frame ${i} has the wrong size`);
    // seq2anim's reduce_color(): rgb888 drops alpha before frames are compared.
    const reduced = Uint8Array.from(rgba);
    if (colorMode === "rgb888") for (let p = 3; p < reduced.length; p += 4) reduced[p] = 255;

    const key = keyframes.has(i) || !last;
    const mask = new Array(n);
    const packed = [];
    for (let p = 0; p < n; p++) {
      const o = p * 4;
      const changed = key || !blockEq2(last, reduced, o);
      mask[p] = changed;
      if (!changed) continue;
      // Packed as BGR / BGRA.
      packed.push(reduced[o + 2], reduced[o + 1], reduced[o]);
      if (bpp === 4) packed.push(reduced[o + 3]);
    }
    const raw = Uint8Array.from(packed);
    const rle = rleCompress(raw, bpp);
    const [pixels, pixelEncoding] = rle.length < raw.length ? [rle, PIXELS.RLE] : [raw, PIXELS.RAW];
    const m = encodeMask(mask);
    if (pixels.length > 0xffff || m.bits > 0xffff) throw new Error(`frame ${i} is too large`);
    encoded.push({ joint: pixelEncoding | (m.encoding << 4), mask: m, pixels });
    maxMask = Math.max(maxMask, m.bits);
    maxPixels = Math.max(maxPixels, pixels.length);
    last = reduced;
  });

  const HEADER = 34;
  const sectionBytes = all.map((s) => 12 + Buffer.byteLength(s.name) + 1);
  const sectionsLen = sectionBytes.reduce((a, b) => a + b, 0);
  const frameLens = encoded.map((f) => 5 + f.mask.data.length + f.pixels.length);
  const framesLen = frameLens.reduce((a, b) => a + b, 0);
  const offsets = [];
  let off = HEADER + sectionsLen;
  for (const l of frameLens) {
    offsets.push(off);
    off += l;
  }

  const out = new Uint8Array(HEADER + sectionsLen + framesLen);
  const v = new DataView(out.buffer);
  out.set(new TextEncoder().encode("bicycle1"), 0);
  v.setUint8(8, 0);
  v.setUint8(9, width);
  v.setUint8(10, height);
  v.setUint8(11, COLOR_MODES[colorMode]);
  v.setUint16(12, maxMask, true);
  v.setUint16(14, maxPixels, true);
  v.setUint8(16, fps);
  v.setUint8(17, 0);
  v.setUint32(18, sectionsLen, true);
  v.setUint32(22, framesLen, true);
  v.setUint32(26, all.length, true);
  v.setUint32(30, encoded.length, true);
  let p = HEADER;
  for (const s of all) {
    v.setUint32(p, s.start, true);
    v.setUint32(p + 4, s.end, true);
    v.setUint32(p + 8, offsets[s.start], true);
    p += 12;
    const name = new TextEncoder().encode(s.name);
    out.set(name, p);
    p += name.length;
    out[p++] = 0;
  }
  for (const f of encoded) {
    v.setUint8(p, f.joint);
    v.setUint16(p + 1, f.mask.bits, true);
    v.setUint16(p + 3, f.pixels.length, true);
    p += 5;
    out.set(f.mask.data, p);
    p += f.mask.data.length;
    out.set(f.pixels, p);
    p += f.pixels.length;
  }
  return out;
}

/**
 * Decodes a .anim (Raw / RLE pixels) back to RGBA frames, following the emulator's own decoder. Used to check
 * that every file round-trips exactly.
 */
export function decodeAnim(file) {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const sig = new TextDecoder().decode(file.subarray(0, 8));
  if (sig !== "bicycle1") throw new Error("not a bicycle1 file");
  const width = file[9];
  const height = file[10];
  const cf = file[11];
  const fps = file[16];
  const sectionsLen = v.getUint32(18, true);
  const sectionCount = v.getUint32(26, true);
  const frameCount = v.getUint32(30, true);
  const sections = [];
  let p = 34;
  for (let i = 0; i < sectionCount; i++) {
    const start = v.getUint32(p, true);
    const end = v.getUint32(p + 4, true);
    const offs = v.getUint32(p + 8, true);
    p += 12;
    let name = "";
    while (file[p]) name += String.fromCharCode(file[p++]);
    p++;
    sections.push({ name, start, end, offs });
  }
  const bpp = cf === 0 ? 3 : 4;
  const n = width * height;
  const cur = new Uint8Array(n * 4);
  const frames = [];
  const offsets = [];
  p = 34 + sectionsLen;
  for (let f = 0; f < frameCount; f++) {
    offsets.push(p);
    const joint = file[p];
    const maskBits = v.getUint16(p + 1, true);
    const pixLen = v.getUint16(p + 3, true);
    const maskData = file.subarray(p + 5, p + 5 + Math.ceil(maskBits / 8));
    const pixData = file.subarray(p + 5 + maskData.length, p + 5 + maskData.length + pixLen);
    p += 5 + maskData.length + pixLen;
    const pe = joint & 15;
    const me = joint >> 4;
    const pix = pe === PIXELS.RLE ? rleDecompress(pixData, bpp) : pixData;
    let bit = 0;
    const read = (k) => {
      let x = 0;
      for (let i = 0; i < k; i++, bit++) x = (x << 1) | ((maskData[bit >> 3] >> (7 - (bit & 7))) & 1);
      return x;
    };
    const present = [];
    if (me === MASK.FULLY_WHITE) for (let i = 0; i < n; i++) present.push(i);
    else if (me === MASK.BITMAP) for (let i = 0; i < n; i++) { if (read(1)) present.push(i); }
    else if (me === MASK.RLE_FIRST_BLACK || me === MASK.RLE_FIRST_WHITE) {
      let on = me === MASK.RLE_FIRST_WHITE;
      let pos = 0;
      while (bit < maskBits) {
        let run = read(3);
        if (run === 7) run = read(8);
        if (on) for (let i = 0; i < run; i++) present.push(pos + i);
        pos += run;
        on = !on;
      }
    }
    present.forEach((px, k) => {
      const s = k * bpp;
      cur[px * 4] = pix[s + 2];
      cur[px * 4 + 1] = pix[s + 1];
      cur[px * 4 + 2] = pix[s];
      cur[px * 4 + 3] = bpp === 4 ? pix[s + 3] : 255;
    });
    frames.push(Uint8Array.from(cur));
  }
  for (const s of sections) if (offsets[s.start] !== s.offs) throw new Error(`section ${s.name}: bad offset`);
  return { width, height, fps, sections, frames };
}

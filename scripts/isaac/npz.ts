// Minimal random-access reader for NumPy .npz files (zip or zip64, stored or deflated),
// so multi-hundred-megabyte recordings can be read one array at a time.

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

interface Entry {
  name: string;
  method: number;
  csize: number;
  offset: number;
}

export interface NpyArray {
  shape: number[];
  data: Float32Array | Uint8Array;
}

export class Npz {
  private fd: number;
  readonly entries = new Map<string, Entry>();

  constructor(path: string) {
    this.fd = openSync(path, "r");
    const size = fstatSync(this.fd).size;
    const tailLen = Math.min(size, 1 << 22);
    const tail = this.read(size - tailLen, tailLen);
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw new Error(`${path}: not a zip file`);
    let count = tail.readUInt16LE(eocd + 10);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (cdOffset === 0xffffffff || count === 0xffff) {
      const loc = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x06, 0x07]));
      const rec = this.read(Number(tail.readBigUInt64LE(loc + 8)), 56);
      count = Number(rec.readBigUInt64LE(32));
      cdOffset = Number(rec.readBigUInt64LE(48));
    }
    const cd = this.read(cdOffset, size - cdOffset);
    let p = 0;
    for (let i = 0; i < count; i++) {
      const method = cd.readUInt16LE(p + 10);
      let csize = cd.readUInt32LE(p + 20);
      const usize32 = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      let lho = cd.readUInt32LE(p + 42);
      const name = cd.subarray(p + 46, p + 46 + nameLen).toString();
      let e = p + 46 + nameLen;
      const end = e + extraLen;
      while (e < end) {
        const id = cd.readUInt16LE(e);
        const sz = cd.readUInt16LE(e + 2);
        if (id === 1) {
          let q = e + 4;
          if (usize32 === 0xffffffff) q += 8;
          if (csize === 0xffffffff) { csize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (lho === 0xffffffff) lho = Number(cd.readBigUInt64LE(q));
        }
        e += 4 + sz;
      }
      const lh = this.read(lho, 30);
      const offset = lho + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
      this.entries.set(name.replace(/\.npy$/, ""), { name, method, csize, offset });
      p += 46 + nameLen + extraLen + commentLen;
    }
  }

  private read(pos: number, len: number) {
    const b = Buffer.alloc(len);
    readSync(this.fd, b, 0, len, pos);
    return b;
  }

  has(key: string) {
    return this.entries.has(key);
  }

  array(key: string): NpyArray {
    const e = this.entries.get(key);
    if (!e) throw new Error(`missing array ${key}`);
    let raw = this.read(e.offset, e.csize);
    if (e.method === 8) raw = inflateRawSync(raw);
    if (raw.subarray(1, 6).toString() !== "NUMPY") throw new Error(`${key}: not .npy`);
    const major = raw[6];
    const hlen = major === 1 ? raw.readUInt16LE(8) : raw.readUInt32LE(8);
    const hstart = major === 1 ? 10 : 12;
    const header = raw.subarray(hstart, hstart + hlen).toString();
    const descr = /'descr':\s*'([^']+)'/.exec(header)?.[1];
    const shape = (/'shape':\s*\(([^)]*)\)/.exec(header)?.[1] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map(Number);
    if (/'fortran_order':\s*True/.test(header)) throw new Error(`${key}: fortran order unsupported`);
    const body = raw.subarray(hstart + hlen);
    const copy = new Uint8Array(body.length);
    copy.set(body);
    if (descr === "<f4") return { shape, data: new Float32Array(copy.buffer, 0, copy.length / 4) };
    if (descr === "|u1") return { shape, data: copy };
    throw new Error(`${key}: dtype ${descr} unsupported`);
  }

  json(key: string): unknown {
    const a = this.array(key);
    // record_team.py can write NaN in knob values, which JSON.parse rejects.
    return JSON.parse(Buffer.from(a.data as Uint8Array).toString().replace(/\bNaN\b/g, "null"));
  }

  close() {
    closeSync(this.fd);
  }
}

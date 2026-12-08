// Minimal EXIF GPS reader for JPEG (runs BEFORE the canvas re-encode strips metadata, PLAN §5.1).
// Returns { lat, lng } or null. No dependencies.

export function readExifGps(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return null;
  let offset = 2;
  while (offset + 4 < view.byteLength) {
    const marker = view.getUint16(offset);
    const size = view.getUint16(offset + 2);
    if (marker === 0xffe1 && view.getUint32(offset + 4) === 0x45786966) {
      return parseTiff(view, offset + 10);
    }
    if ((marker & 0xff00) !== 0xff00 || size < 2) return null;
    offset += 2 + size;
  }
  return null;
}

function parseTiff(view, start) {
  const little = view.getUint16(start) === 0x4949;
  const u16 = (o) => view.getUint16(o, little);
  const u32 = (o) => view.getUint32(o, little);
  const ifd0 = start + u32(start + 4);
  let gpsOffset = null;
  const n0 = u16(ifd0);
  for (let i = 0; i < n0; i++) {
    const e = ifd0 + 2 + i * 12;
    if (u16(e) === 0x8825) gpsOffset = start + u32(e + 8);
  }
  if (gpsOffset === null) return null;
  const tags = {};
  const n = u16(gpsOffset);
  for (let i = 0; i < n; i++) {
    const e = gpsOffset + 2 + i * 12;
    const tag = u16(e);
    const count = u32(e + 4);
    if (tag === 1 || tag === 3) tags[tag] = String.fromCharCode(view.getUint8(e + 8));
    if ((tag === 2 || tag === 4) && count === 3) {
      const p = start + u32(e + 8);
      const r = (k) => u32(p + k * 8) / (u32(p + k * 8 + 4) || 1);
      tags[tag] = r(0) + r(1) / 60 + r(2) / 3600;
    }
  }
  if (typeof tags[2] !== "number" || typeof tags[4] !== "number") return null;
  const lat = tags[1] === "S" ? -tags[2] : tags[2];
  const lng = tags[3] === "W" ? -tags[4] : tags[4];
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null;
  return { lat, lng };
}

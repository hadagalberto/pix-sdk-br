/**
 * Independent BR Code oracles for tests: official vectors copied from the BCB
 * manual, a table-driven CRC16 (the implementation under test is a bitwise
 * loop), a hand-written TLV builder and a TLV walker. Nothing here imports
 * from `src/`.
 *
 * Vectors: BCB "Manual de Padrões para Iniciação do Pix", version 2.10.0
 * (file II_ManualdePadroesparaIniciacaodoPix.pdf from the Regulamento Pix page
 * on bcb.gov.br), downloaded 2026-12-03. The PDF wraps long strings over several lines; each
 * vector below was re-joined and checked two ways: its TLV table in the same
 * section, and its trailing CRC recomputed by `independentCrc` (see
 * `test/brcode-official-vectors.test.ts`).
 */

/** §2.6.3, static QR with a random key. */
export const MANUAL_STATIC =
  "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D";

/** §2.7.2, dynamic QR. */
export const MANUAL_DYNAMIC =
  "00020101021226700014br.gov.bcb.pix2548pix.example.com/8b3da2f39a4140d1a91abd93113bd4415204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***630464E4";

/** §2.8.5.1, composite QR with recurrence only. */
export const MANUAL_COMPOSITE_REC_ONLY =
  "00020126180014br.gov.bcb.pix5204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***80740014br.gov.bcb.pix2552pix.example.com/rec/2353c790eefb11eaadc10242ac1200026304F2DA";

/**
 * §2.8.5.2, composite QR with static data and recurrence. The
 * summary table of that section prints "26 70 / 01 48", but the TLV breakdown and
 * the final string below it use "26 58 / 01 36", which is what a
 * 36-character key requires; the string is used.
 */
export const MANUAL_COMPOSITE_STATIC =
  "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865406100.505802BR5913Fulano de Tal6008BRASILIA62070503***80740014br.gov.bcb.pix2552pix.example.com/rec/2353c790eefb11eaadc10242ac12000263042875";

/** §2.8.5.3, composite QR with dynamic payment and recurrence. */
export const MANUAL_COMPOSITE_DYNAMIC =
  "00020101021226700014br.gov.bcb.pix2548pix.example.com/8b3da2f39a4140d1a91abd93113bd4415204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***80740014br.gov.bcb.pix2552pix.example.com/rec/2353c790eefb11eaadc10242ac1200026304FB42";

const CRC_TABLE = (() => {
  const table: number[] = [];
  for (let i = 0; i < 256; i += 1) {
    let value = i << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 0x8000) !== 0 ? ((value << 1) ^ 0x1021) & 0xffff : (value << 1) & 0xffff;
    }
    table.push(value);
  }
  return table;
})();

/** Table-driven CRC16/CCITT-FALSE over UTF-8. Check value: "123456789" gives 29B1. */
export function independentCrc(text: string): string {
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(text)) {
    crc = ((crc << 8) & 0xffff) ^ (CRC_TABLE[(crc >>> 8) ^ byte] ?? 0);
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/** One EMV TLV field: ID + 2-digit character length + value. */
export function tlv(id: string, value: string): string {
  return `${id}${String(value.length).padStart(2, "0")}${value}`;
}

/** Appends `6304` and the independent CRC to a payload body. */
export function withCrc(body: string): string {
  const prefix = `${body}6304`;
  return prefix + independentCrc(prefix);
}

/** Walks one TLV level into `[id, value]` pairs; throws on malformed input. */
export function walkTlv(data: string): [string, string][] {
  const out: [string, string][] = [];
  let offset = 0;
  while (offset < data.length) {
    const id = data.slice(offset, offset + 2);
    const length = Number.parseInt(data.slice(offset + 2, offset + 4), 10);
    if (!/^\d{2}$/.test(id) || Number.isNaN(length) || offset + 4 + length > data.length) {
      throw new Error(`malformed TLV at offset ${String(offset)}`);
    }
    out.push([id, data.slice(offset + 4, offset + 4 + length)]);
    offset += 4 + length;
  }
  return out;
}

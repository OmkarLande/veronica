// A QR code for the two-factor setup page, drawn in the browser so the secret never
// leaves it. Always version 6 (41×41), error level L, mask 0: one size keeps this small.
// shortcut: 134 bytes at most, add versions when a longer text needs a code.

const SIZE = 41;
const DATA = 136; // data bytes, in 2 blocks of 68
const EC = 18; // error correction bytes per block
const FORMAT = 0b111011111000100; // level L, mask 0

const exp: number[] = [];
const log: number[] = [];
for (let i = 0, x = 1; i < 255; i++) {
  exp[i] = x;
  log[x] = i;
  x <<= 1;
  if (x > 255) x ^= 0x11d;
}
const mul = (a: number, b: number) => (a && b ? exp[(log[a] + log[b]) % 255] : 0);

function errorCorrection(block: number[]): number[] {
  let gen = [1];
  for (let i = 0; i < EC; i++) {
    const next = [...gen, 0];
    gen.forEach((g, j) => (next[j + 1] ^= mul(g, exp[i])));
    gen = next;
  }
  const rem = [...block, ...Array<number>(EC).fill(0)];
  for (let i = 0; i < block.length; i++) {
    const f = rem[i];
    gen.forEach((g, j) => (rem[i + j] ^= mul(g, f)));
  }
  return rem.slice(block.length);
}

/** The dark cells, row by row, or null if the text is too long. */
export function qrCells(text: string): boolean[][] | null {
  const bytes = [...new TextEncoder().encode(text)];
  if (bytes.length > DATA - 2) return null;

  // Mode 4 (bytes), the length, the text, then padding. The 4-bit mode shifts it all by half a byte.
  const nibbles = [4, bytes.length >> 4, bytes.length & 15, ...bytes.flatMap((b) => [b >> 4, b & 15]), 0];
  const data: number[] = [];
  for (let i = 0; i < nibbles.length; i += 2) data.push((nibbles[i] << 4) | nibbles[i + 1]);
  for (let pad = 0xec; data.length < DATA; pad ^= 0xec ^ 0x11) data.push(pad);

  const blocks = [data.slice(0, DATA / 2), data.slice(DATA / 2)];
  const ec = blocks.map(errorCorrection);
  const stream: number[] = [];
  for (let i = 0; i < DATA / 2; i++) stream.push(blocks[0][i], blocks[1][i]);
  for (let i = 0; i < EC; i++) stream.push(ec[0][i], ec[1][i]);

  const cells: (boolean | undefined)[][] = Array.from({ length: SIZE }, () => Array(SIZE).fill(undefined));
  const set = (x: number, y: number, on: boolean) => {
    if (x >= 0 && y >= 0 && x < SIZE && y < SIZE) cells[y][x] = on;
  };
  for (let i = 0; i < SIZE; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [SIZE - 4, 3], [3, SIZE - 4]])
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
  for (let dy = -2; dy <= 2; dy++)
    for (let dx = -2; dx <= 2; dx++) set(SIZE - 7 + dx, SIZE - 7 + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  for (let i = 0; i < 15; i++) {
    const on = ((FORMAT >> i) & 1) === 1;
    if (i < 6) set(8, i, on);
    else if (i < 8) set(8, i + 1, on);
    else set(i === 8 ? 7 : 14 - i, 8, on);
    if (i < 8) set(SIZE - 1 - i, 8, on);
    else set(8, SIZE - 15 + i, on);
  }
  set(8, SIZE - 8, true);

  let bit = 0;
  for (let right = SIZE - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < SIZE; v++)
      for (const x of [right, right - 1]) {
        const y = (right + 1) & 2 ? v : SIZE - 1 - v;
        if (cells[y][x] !== undefined) continue;
        const on = (((stream[bit >> 3] ?? 0) >> (7 - (bit & 7))) & 1) === 1;
        bit++;
        cells[y][x] = on !== ((x + y) % 2 === 0);
      }
  }
  return cells as boolean[][];
}

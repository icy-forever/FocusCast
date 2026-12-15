/** Reverses the row order of tightly packed RGBA8 pixels in place (GL readback is bottom-up). */
export function flipRowsInPlace(data: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 4;
  if (data.length < stride * height) throw new RangeError(`Expected ${stride * height} bytes, got ${data.length}`);
  const row = new Uint8Array(stride);
  for (let top = 0, bottom = height - 1; top < bottom; top++, bottom--) {
    const a = top * stride;
    const b = bottom * stride;
    row.set(data.subarray(a, a + stride));
    data.copyWithin(a, b, b + stride);
    data.set(row, b);
  }
  return data;
}

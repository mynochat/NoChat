declare function jsQR(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options?: { inversionAttempts?: 'dontInvert' | 'onlyInvert' | 'attemptBoth' | 'invertFirst' }
): { data: string; location?: unknown } | null
export default jsQR
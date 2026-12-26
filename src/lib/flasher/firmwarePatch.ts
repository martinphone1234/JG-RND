// Applies our firmware patch (public/firmware/rnd-v1.4-patch.json, made by firmware/build.py) to the
// official RNDsynth-v1.4.bin. Only this project's own code is hosted; the stock file comes from the user.

export interface FirmwarePatchRecord {
  offset: number;
  bytesHex: string;
}

export interface FirmwarePatchFile {
  version: string;
  baseSha256: string;
  baseSize: number;
  resultSha256: string;
  resultSize: number;
  patches: FirmwarePatchRecord[];
}

async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return bytes;
}

// Both hashes are checked, so nothing unverified can reach the flasher.
export async function applyFirmwarePatch(stock: ArrayBuffer, patch: FirmwarePatchFile): Promise<Uint8Array> {
  if (stock.byteLength !== patch.baseSize || (await sha256Hex(stock)) !== patch.baseSha256) {
    throw new Error("This isn't the official RNDsynth v1.4 file. Download it again from Cyma Forma.");
  }

  const result = new Uint8Array(patch.resultSize);
  result.set(new Uint8Array(stock).subarray(0, patch.resultSize));
  for (const record of patch.patches) {
    const bytes = hexToBytes(record.bytesHex);
    if (record.offset + bytes.length > patch.resultSize) {
      throw new Error('Patch file is corrupt (record past end of image).');
    }
    result.set(bytes, record.offset);
  }

  if ((await sha256Hex(result)) !== patch.resultSha256) {
    throw new Error('Patched firmware failed verification. Nothing will be flashed.');
  }
  return result;
}

import { gcm } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { getRandomBytes } from 'expo-crypto';

const B64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** UTF-8 without depending on TextEncoder, which is not universal in Hermes. */
export function utf8(text: string): Uint8Array {
  const encoded = encodeURIComponent(text);
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i += 1) {
    if (encoded[i] === '%') {
      bytes.push(parseInt(encoded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      // Use the current character, not the first one: reading index 0 here
      // turned every unescaped byte into 'G' and broke every HMAC signature.
      bytes.push(encoded.charCodeAt(i));
    }
  }
  return Uint8Array.from(bytes);
}

export function utf8Decode(bytes: Uint8Array): string {
  // Decode UTF-8 manually instead of round-tripping through
  // `decodeURIComponent`. That shortcut treated literal `%` characters in the
  // payload (e.g. "75%。" or "%APPDATA%") as escape prefixes, threw
  // "URI malformed", and left every Chinese character shown as %E5%XX.
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const byte = bytes[i];
    if (byte < 0x80) {
      out += String.fromCharCode(byte);
      i += 1;
      continue;
    }
    let code = 0;
    let extra = 0;
    if ((byte & 0xe0) === 0xc0) {
      code = byte & 0x1f;
      extra = 1;
    } else if ((byte & 0xf0) === 0xe0) {
      code = byte & 0x0f;
      extra = 2;
    } else if ((byte & 0xf8) === 0xf0) {
      code = byte & 0x07;
      extra = 3;
    } else {
      out += '\uFFFD';
      i += 1;
      continue;
    }
    if (i + extra >= bytes.length) {
      out += '\uFFFD';
      break;
    }
    let valid = true;
    for (let k = 1; k <= extra; k += 1) {
      const next = bytes[i + k];
      if ((next & 0xc0) !== 0x80) {
        valid = false;
        break;
      }
      code = (code << 6) | (next & 0x3f);
    }
    if (!valid) {
      out += '\uFFFD';
      i += 1;
      continue;
    }
    if (code > 0xffff) {
      const gap = code - 0x10000;
      out += String.fromCharCode(0xd800 + (gap >> 10), 0xdc00 + (gap & 0x3ff));
    } else {
      out += String.fromCharCode(code);
    }
    i += extra + 1;
  }
  return out;
}

export function b64uEncode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64_ALPHABET[(triple >> 18) & 63];
    out += B64_ALPHABET[(triple >> 12) & 63];
    if (i + 1 < bytes.length) out += B64_ALPHABET[(triple >> 6) & 63];
    if (i + 2 < bytes.length) out += B64_ALPHABET[triple & 63];
  }
  return out;
}

export function b64uDecode(text: string): Uint8Array {
  const clean = text.replace(/=+$/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const value = B64_ALPHABET.indexOf(clean[i]);
    if (value < 0) continue;
    // Keep only the unconsumed low bits; without the mask the accumulator
    // exceeds Number.MAX_SAFE_INTEGER on multi-megabyte bodies.
    buffer = ((buffer << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(bytes);
}

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function newNonce(): string {
  return b64uEncode(getRandomBytes(16));
}

export function secretBytes(secret: string): Uint8Array {
  return b64uDecode(secret);
}

export function signRequest(
  secret: Uint8Array,
  method: string,
  path: string,
  timestamp: string,
  nonce: string,
  body: Uint8Array,
): string {
  const digest = toHex(sha256(body));
  const message = utf8(`${method}\n${path}\n${timestamp}\n${nonce}\n${digest}`);
  return b64uEncode(hmac(sha256, secret, message));
}

export function encryptRequest(
  secret: Uint8Array,
  nonce: string,
  plaintext: Uint8Array,
): Uint8Array {
  const key = hkdf(sha256, secret, utf8(nonce), utf8('logtrace-request-v1'), 32);
  const iv = getRandomBytes(12);
  const ciphertext = gcm(key, iv).encrypt(plaintext);
  const packed = new Uint8Array(12 + ciphertext.length);
  packed.set(iv);
  packed.set(ciphertext, 12);
  return packed;
}

export function decryptResponse(
  secret: Uint8Array,
  nonce: string,
  packed: Uint8Array,
): Uint8Array {
  if (packed.length < 12 + 16) throw new Error('响应密文不完整');
  const key = hkdf(sha256, secret, utf8(nonce), utf8('logtrace-response-v1'), 32);
  return gcm(key, packed.slice(0, 12)).decrypt(packed.slice(12));
}

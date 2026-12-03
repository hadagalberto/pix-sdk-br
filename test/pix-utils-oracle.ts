/**
 * Independent BR Code decoder used as a test oracle: `pix-utils` (MIT,
 * https://github.com/thalesog/pix-utils), a devDependency only. It shares no
 * code with this SDK. `parsePix` returns an error object instead of throwing,
 * so this wrapper turns every failure (error object or INVALID element) into
 * a thrown Error and keeps the assertions honest.
 */

import {
  hasError,
  parsePix,
  PixElementType,
  type DynamicPixEmvElements,
  type RecurrencePixEmvElements,
  type StaticPixEmvElements,
} from "pix-utils";

export type DecodedPix = StaticPixEmvElements | DynamicPixEmvElements | RecurrencePixEmvElements;

export function decodeWithPixUtils(code: string): DecodedPix {
  const decoded = parsePix(code);
  if (hasError(decoded)) throw new Error(`pix-utils rejected the BR Code: ${decoded.message}`);
  if (decoded.type === PixElementType.INVALID) {
    throw new Error(`pix-utils reported INVALID: ${decoded.details}`);
  }
  return decoded;
}

/** Errors raised while parsing a BR Code. */

import { PixError } from "../client/errors.js";

/** Stable reason codes for `PixBrCodeError`. */
export type BrCodeFailureCode =
  /** The TLV structure is malformed or truncated. */
  | "INVALID_TLV"
  /** The `6304` CRC16 does not match the preceding characters. */
  | "CRC_MISMATCH"
  /** A field the BCB manual marks as mandatory is absent. */
  | "MISSING_FIELD"
  /** A field is present but its value is not allowed. */
  | "INVALID_FIELD"
  /** No merchant account template carries the Pix GUI `br.gov.bcb.pix`. */
  | "NOT_PIX"
  /** The BR Code carries no payload location to fetch. */
  | "NO_LOCATION";

/** A BR Code string could not be parsed or failed validation. */
export class PixBrCodeError extends PixError {
  readonly code: BrCodeFailureCode;

  constructor(code: BrCodeFailureCode, message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "PixBrCodeError";
    this.code = code;
  }
}

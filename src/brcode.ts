/**
 * `pix-sdk-br/brcode`: BR Code generation and parsing only.
 *
 * This entry point imports nothing from Node.js and does not load the HTTP
 * client, so it bundles for browsers, edge runtimes and React Native.
 */

export {
  MAX_LOCATION_LENGTH,
  PIX_GUI,
  createCompositeBrCode,
  createDynamicBrCode,
  createStaticBrCode,
  crc16CcittFalse,
  detectPixKeyType,
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- legacy API, kept for compatibility
  generateBrCode,
  isValidCnpj,
  isValidCpf,
  normalizeLocation,
  type BrCodeOptions,
  type CompositeBrCodeOptions,
  type CompositePayment,
  type DynamicBrCodeOptions,
  type MerchantOptions,
  type PixKeyType,
  type PointOfInitiation,
  type StaticBrCodeOptions,
} from "./payload/brcode.js";
export { PixBrCodeError, type BrCodeFailureCode } from "./payload/brcode-errors.js";
export {
  brCodeLocation,
  parseBrCode,
  type ParsedBrCode,
  type ParsedBrCodeBase,
  type ParsedCompositeBrCode,
  type ParsedDynamicBrCode,
  type ParsedStaticBrCode,
} from "./payload/brcode-parse.js";
export { PixError } from "./client/errors.js";

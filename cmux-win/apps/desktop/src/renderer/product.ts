import { version } from "../../package.json";
/** User-facing product identity. Wire/state identifiers (CWINMUX_*, pipes, userData) are unchanged. */
export const PRODUCT_NAME = "cmux Studio";
export const PRODUCT_TAGLINE = "Windows terminal workspace for coding agents";
// One source of the version: apps/desktop/package.json (bump with npm run version:beta / version:release).
export const PRODUCT_VERSION: string = version;
export const PRODUCT_LICENSE = "GPL-3.0-or-later";
export const PRODUCT_CLI = "cmux-win";
export const PRODUCT_ATTRIBUTION =
  "cmux Studio is an independent Windows community fork built on cmux-win and cmux by manaflow. It is not an official manaflow release.";

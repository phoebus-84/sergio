// ---------------------------------------------------------------------------
// How large a text the gateway reads and writes
// ---------------------------------------------------------------------------
// One rule for a text's size (ADR-0065): 8 MiB of its bytes, decoded.
// - A read through file/* sends a text whole up to it, and in ranges beyond.
// - A write of a larger text is refused 413, and nothing is written.
// - What a change replaces is kept whatever its size (ADR-0084): it is copied
//   on disk, never read as a text.
// It used to be three numbers: a text between 8 and 16 MiB could be written
// and not read back whole, and file/* took no text over 1 MiB.
// ---------------------------------------------------------------------------

/** The largest text, in bytes, that is read whole and written. */
export const TEXT_LIMIT = 8 * 1024 * 1024;

/**
 * The largest body a route that writes a text takes, in bytes: twice the
 * text, room for a text of the limit sent as JSON once each of its
 * characters is escaped into at most two (a quote, a backslash, a line end,
 * a tab). A text full of other control characters, escaped as six, may not
 * fit, and is refused as a body over the limit. Only these routes take it: a
 * body is read before the token is checked, so a global limit this size
 * would let any caller make the gateway buffer it.
 */
export const FILE_BODY_LIMIT = 2 * TEXT_LIMIT;

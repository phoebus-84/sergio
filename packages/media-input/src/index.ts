// ---------------------------------------------------------------------------
// A media file somebody named, opened as that file alone
// ---------------------------------------------------------------------------
// FFmpeg reads more than what it is given: a playlist (HLS, DASH, a concat
// script) has it open every file the list names, and a name that is an address
// has it ask the network. Whoever is handed a file by somebody else says here
// what may be opened: files, by the protocols, and media whose bytes are all in
// the one file, by the formats. A playlist is then refused before anything it
// names is looked at.
//
// A name is a name: FFmpeg reads `%02d` and `*` in a picture's as a pattern, and
// opens every file it matches. Whoever names a file here means that one, so no
// pattern is read in it. A numbered sequence a program made itself is another
// kind of input, and is not opened by this module. A picture is what its first
// bytes say, not its extension: read as another kind and held as a still, it
// would be asked for without end.
//
// The options are FFmpeg's own, and of one input: they go right before the
// `-i` they hold.
// ---------------------------------------------------------------------------

import { closeSync, openSync, readSync, statSync } from "node:fs";

/**
 * The formats that hold what they are in one file, by FFmpeg's names: a name
 * this FFmpeg does not have is no error. Not here, for they open other files:
 * hls, dash, webm_dash_manifest, concat, imf, vobsub, mlv, sdp, rtsp, rtp,
 * avisynth, vapoursynth, and the devices.
 *
 * image2 is what FFmpeg reads a picture with by its extension. It is the one
 * that reads a pattern in a name: `fileInput` turns that off, does not allow it,
 * or names the reader of what the picture is.
 */
export const SELF_CONTAINED_FORMATS: readonly string[] = `
  mov mp4 m4a 3gp 3g2 mj2 matroska webm avi asf asf_o flv live_flv mpeg mpegts mpegtsraw mpegvideo m4v mxf mxg gxf nut ogg wtv rm ivr swf nsv nuv
  dv ivf y4m yuv4mpegpipe h261 h263 h264 hevc vvc evc av1 obu vc1 vc1test avs2 avs3 cavsvideo dirac dnxhd mjpeg mjpeg_2000 smjpeg rawvideo r3d
  bink binka smk flic roq ipmovie film_cpk c93 cdxl dxa ea fli mm mv mvi psxstr rl2 rpl siff thp tmv vmd wc3movie wsvqa xmv yop filmstrip frm
  wav w64 aiff caf au voc mp2 mp3 aac ac3 ac4 eac3 dts dtshd truehd mlp flac alac ape tta tak wv shn mpc mpc8 opus oma qcp amr amrnb amrwb
  gsm ilbc g722 g723_1 g726 g726le g729 aptx aptx_hd sbc lc3 loas latm dsf iff iss sox ircam nistsphere pvf avr aa aax ast adx vag xwma xvag
  codec2 codec2raw spdif s337m wsaud wsd wve act bit daud osq rka laf dfpwm
  s8 s16be s16le s24be s24le s32be s32le u8 u16be u16le u24be u24le u32be u32le f32be f32le f64be f64le alaw mulaw
  image2 image2pipe apng gif ico webp_anim jpegxl_anim fits
  alias_pix brender_pix bmp_pipe cri_pipe dds_pipe dpx_pipe exr_pipe gem_pipe gif_pipe hdr_pipe j2k_pipe jpeg_pipe jpegls_pipe jpegxl_pipe pam_pipe
  pbm_pipe pcx_pipe pfm_pipe pgm_pipe pgmyuv_pipe pgx_pipe phm_pipe photocd_pipe pictor_pipe png_pipe ppm_pipe psd_pipe qdraw_pipe qoi_pipe sgi_pipe
  sunrast_pipe svg_pipe tiff_pipe vbn_pipe webp_pipe xbm_pipe xpm_pipe xwd_pipe
  srt ass webvtt scc sup dvbsub dvbtxt
`.trim().split(/\s+/);

const PROTOCOLS = "file,crypto,data";
const WITH_PICTURES = SELF_CONTAINED_FORMATS.join(",");
/** Without image2, the only one of them that reads a pattern in a name, or opens a picture's planes beside it (`a.Y`, `a.U`, `a.V`). */
const WITHOUT_IMAGE2 = SELF_CONTAINED_FORMATS.filter((format) => format !== "image2").join(",");

/** What may stand for more than itself in a name, by any FFmpeg: `%02d`, and the shell's. */
const PATTERN = /[%*?[\]{}\\]/;
/** The pictures image2 takes by their extension and that say nothing of themselves in their first bytes: opened by their extension, as FFmpeg does. */
const BY_EXTENSION = /\.(?:tga|pcx|pic|pct|pict|ptx|cri|pgmyuv|vbn|im1|im8|im24|im32|xface|pix|xwd|dng)$/i;

/**
 * The pictures told by how they begin: FFmpeg's reader of that format alone,
 * which reads one file and knows no pattern, and the extensions that are true
 * to it. The extension is the name's to say and the bytes are the picture's:
 * a browser saves a PNG as `photo [1].jpg`.
 */
const PICTURES: readonly { reader: string; extensions: RegExp; is: (head: Buffer) => boolean }[] = (() => {
  const at = (hex: string, offset = 0) => (head: Buffer) => head.subarray(offset, offset + hex.length / 2).toString("hex") === hex;
  const text = (start: string) => (head: Buffer) => head.toString("latin1", 0, start.length) === start;
  const any = (...tests: ((head: Buffer) => boolean)[]) => (head: Buffer) => tests.some((test) => test(head));
  const pnm = (kinds: string) => (head: Buffer) => head[0] === 0x50 && kinds.includes(String.fromCharCode(head[1] ?? 0)) && /\s/.test(String.fromCharCode(head[2] ?? 0));
  return [
    { reader: "png_pipe", extensions: /\.png$/i, is: at("89504e470d0a1a0a") },
    { reader: "jpegls_pipe", extensions: /\.jls$/i, is: at("ffd8fff7") },
    { reader: "jpeg_pipe", extensions: /\.(?:jpe?g|ljpg)$/i, is: at("ffd8ff") },
    { reader: "webp_pipe", extensions: /\.webp$/i, is: (head) => text("RIFF")(head) && at("57454250", 8)(head) },
    { reader: "bmp_pipe", extensions: /\.(?:bmp|dib)$/i, is: (head) => text("BM")(head) && at("00000000", 6)(head) },
    { reader: "tiff_pipe", extensions: /\.tiff?$/i, is: any(at("49492a00"), at("4d4d002a")) },
    { reader: "jpegxl_pipe", extensions: /\.jxl$/i, is: any(at("ff0a"), at("0000000c4a584c20")) },
    { reader: "j2k_pipe", extensions: /\.(?:jp2|j2k|j2c|jpc|jpf)$/i, is: any(at("0000000c6a502020"), at("ff4fff51")) },
    { reader: "exr_pipe", extensions: /\.exr$/i, is: at("762f3101") },
    { reader: "dpx_pipe", extensions: /\.dpx$/i, is: any(text("SDPX"), text("XPDS")) },
    { reader: "qoi_pipe", extensions: /\.qoi$/i, is: text("qoif") },
    { reader: "psd_pipe", extensions: /\.psd$/i, is: text("8BPS") },
    { reader: "dds_pipe", extensions: /\.dds$/i, is: text("DDS ") },
    { reader: "hdr_pipe", extensions: /\.hdr$/i, is: any(text("#?RADIANCE"), text("#?RGBE")) },
    { reader: "sgi_pipe", extensions: /\.(?:sgi|rgba?)$/i, is: at("01da") },
    { reader: "sunrast_pipe", extensions: /\.(?:sun|ras|rs|sunras)$/i, is: at("59a66a95") },
    { reader: "xpm_pipe", extensions: /\.xpm$/i, is: text("/* XPM") },
    { reader: "xbm_pipe", extensions: /\.xbm$/i, is: (head) => /^#define\s+\S*_?width\s/.test(head.toString("latin1")) },
    { reader: "pbm_pipe", extensions: /\.pbm$/i, is: pnm("14") },
    { reader: "pgm_pipe", extensions: /\.pgm$/i, is: pnm("25") },
    { reader: "ppm_pipe", extensions: /\.ppm$/i, is: pnm("36") },
    { reader: "pam_pipe", extensions: /\.pam$/i, is: pnm("7") },
    { reader: "pfm_pipe", extensions: /\.pfm$/i, is: pnm("Ff") },
    { reader: "phm_pipe", extensions: /\.phm$/i, is: pnm("Hh") },
    { reader: "svg_pipe", extensions: /\.svg$/i, is: (head) => /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[^]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/.test(head.toString("utf8").replace(/^\uFEFF/, "")) },
  ];
})();

/** The first bytes of a regular file; null of anything else, which is not opened here: a pipe would be waited on. */
function headOf(file: string): Buffer | null {
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const head = Buffer.alloc(4096);
    return head.subarray(0, readSync(fd, head, 0, head.length, 0));
  } catch {
    return null; // FFmpeg says why it cannot be read
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** What was named is no regular file: a folder, a FIFO or a device, which a program would wait on or fail at; or a name with a pattern in it and no file of that name. */
export class NotAFileError extends Error {
  constructor(readonly file: string, why: string) {
    super(`${file} ${why}`);
    this.name = "NotAFileError";
  }
}

/** Refuse what is there and is no regular file (NotAFileError): for a file a person or an agent names, which no program is to wait on. Gives the file back. */
export function regularFile(file: string): string {
  const there = statSync(file, { throwIfNoEntry: false });
  if (there && !there.isFile()) throw new NotAFileError(file, "is not a file: a folder, a pipe or a device is not opened");
  return file;
}

const kindOf = (file: string) => {
  const head = headOf(file);
  return head === null ? undefined : PICTURES.find(({ is }) => is(head));
};

/** One that is not there is the program's to say, in its own words, unless it could take the name for others'. */
function sameName(file: string): void {
  if (PATTERN.test(file) && !statSync(file, { throwIfNoEntry: false })) throw new NotAFileError(file, "is not there: no pattern is read in its name");
}

/**
 * The arguments that open `file`, a file somebody named: that file, by exactly
 * that name, and nothing it lists. What else is said of the input (`-ss`,
 * `-loop`) goes before them. Throws NotAFileError when the name has a pattern in
 * it and no file has the name. A pipe is opened: who is to wait on none asks
 * `regularFile` first.
 */
export function fileInput(file: string): string[] {
  sameName(file);
  const only = (formats: string, reader: readonly string[] = []) => ["-protocol_whitelist", PROTOCOLS, "-format_whitelist", formats, ...reader, "-i", file];
  const one = ["-f", "image2", "-pattern_type", "none"];
  // FFmpeg finds a plain name's format by the bytes; but a PAM's, which it takes from the extension.
  if (!PATTERN.test(file) && !/\.y$/i.test(file)) {
    return /\.(?:png|jpe?g|webp|bmp|tiff?)$/i.test(file) && kindOf(file)?.reader === "pam_pipe" ? only(WITH_PICTURES, ["-f", "pam_pipe"]) : only(WITH_PICTURES);
  }
  const kind = kindOf(file);
  // True to its extension it is read whole, as under a plain name; else by the reader of what it is.
  if (kind) return only(WITH_PICTURES, kind.extensions.test(file) && kind.reader !== "psd_pipe" ? one : ["-f", kind.reader]);
  return BY_EXTENSION.test(file) ? only(WITH_PICTURES, one) : only(WITHOUT_IMAGE2);
}

/**
 * A list a program writes to have FFmpeg join files somebody named, one after
 * the other: its text, and the arguments that open it once it is written at
 * `list`. Each file is opened as `fileInput` opens one, by the options said
 * beside its name, so a list among them is not followed. For sounds and clips:
 * a picture whose name has a pattern in it is refused.
 */
export function listOfFiles(files: readonly string[]): { text: string; input: (list: string) => string[] } {
  const lines = files.flatMap((file) => {
    sameName(regularFile(file));
    if (/[\r\n]/.test(file)) throw new Error(`${JSON.stringify(file)} has a line break in its name: it cannot be in a list`);
    const formats = PATTERN.test(file) || /\.y$/i.test(file) ? WITHOUT_IMAGE2 : WITH_PICTURES;
    return [`file '${file.replace(/'/g, "'\\''")}'`, `option protocol_whitelist ${PROTOCOLS}`, `option format_whitelist ${formats}`];
  });
  return {
    text: `${lines.join("\n")}\n`,
    input: (list) => ["-protocol_whitelist", PROTOCOLS, "-format_whitelist", "concat", "-f", "concat", "-safe", "0", "-i", list],
  };
}

/** A program's arguments with each input that is one of `files` opened as `fileInput` opens it: for who builds a command apart from running it. */
export function openedAlone(args: readonly string[], files: readonly string[]): string[] {
  const named = new Set(files);
  return args.flatMap((arg, i) => {
    if (args[i - 1] === "-i" && named.has(arg)) return [];
    return arg === "-i" && named.has(args[i + 1]!) ? fileInput(args[i + 1]!) : [arg];
  });
}

/** Arguments without what these functions say of formats and protocols: what a program is asked to do, whoever names a cache by it. */
export const withoutWhitelists = (args: readonly string[]): string[] =>
  args.filter((arg, i) => !/^-(?:protocol|format)_whitelist$/.test(arg) && !/^-(?:protocol|format)_whitelist$/.test(args[i - 1] ?? ""));

/** What to say of a file refused because it is a list of others, from what the program wrote; null when it failed for another reason. */
export function refusedAsList(stderr: string): string | null {
  const format = /\[([^\]@]+) @ [^\]]*\] Format not on whitelist/.exec(stderr)?.[1]?.trim();
  return format === undefined ? null : `it is "${format}", a playlist or another format that is not one media file by itself: only the file itself is opened`;
}

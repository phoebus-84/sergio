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
// kind of input, and is not opened by this module.
//
// The options are FFmpeg's own, and of one input: they go right before the
// `-i` they hold.
// ---------------------------------------------------------------------------

import { statSync } from "node:fs";

/**
 * The formats that hold what they are in one file, by FFmpeg's names: a name
 * this FFmpeg does not have is no error. Not here, for they open other files:
 * hls, dash, webm_dash_manifest, concat, imf, vobsub, mlv, sdp, rtsp, rtp,
 * avisynth, vapoursynth, and the devices.
 *
 * image2 is what FFmpeg says of a JPEG. It is the one that reads a pattern in a
 * name: `fileInput` turns that off, or does not allow it.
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
/** The pictures image2 takes by their extension: with a pattern in the name, only it opens them. */
const IMAGE2_PICTURE = /\.(?:jpe?g|ljpg|jls|png|pgm|ppm|pam|pfm|pbm|phm|pgmyuv|tga|bmp|dib|dng|pcx|pic|pct|pict|ptx|cri|sgi|rgba?|tiff?|exr|dpx|jp2|j2k|j2c|jpc|jpf|xwd|hdr|qoi|jxl|webp|svg|vbn|sun|ras|rs|im1|im8|im24|im32|sunras|xbm|xpm|xface|pix|dds)$/i;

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
  const planes = /\.y$/i.test(file);
  if (!PATTERN.test(file) && !planes) return ["-protocol_whitelist", PROTOCOLS, "-format_whitelist", WITH_PICTURES, "-i", file];
  if (IMAGE2_PICTURE.test(file)) return ["-protocol_whitelist", PROTOCOLS, "-format_whitelist", WITH_PICTURES, "-f", "image2", "-pattern_type", "none", "-i", file];
  return ["-protocol_whitelist", PROTOCOLS, "-format_whitelist", WITHOUT_IMAGE2, "-i", file];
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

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
// The options are FFmpeg's own, and of one input: they go right before the
// `-i` they hold.
// ---------------------------------------------------------------------------

/**
 * The formats that hold what they are in one file, by FFmpeg's names: a name
 * this FFmpeg does not have is no error. Not here, for they open other files:
 * hls, dash, webm_dash_manifest, concat, imf, vobsub, mlv, sdp, rtsp, rtp,
 * avisynth, vapoursynth, and the devices.
 *
 * image2 is what FFmpeg says of a JPEG, and what `-loop` needs. It reads a name
 * with `%d` in it as a sequence: files beside it, of its own folder.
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

/** What an input may be opened by, and what it may be: an FFmpeg or FFprobe input's options, before its `-i`. */
export const ONLY_THIS_FILE: readonly string[] = Object.freeze([
  "-protocol_whitelist", "file,crypto,data",
  "-format_whitelist", SELF_CONTAINED_FORMATS.join(","),
]);

/** The arguments that open `file`, and nothing it names. What else is said of the input (`-ss`, `-loop`) goes before them. */
export const fileInput = (file: string): string[] => [...ONLY_THIS_FILE, "-i", file];

/** What to say of a file refused because it is a list of others, from what the program wrote; null when it failed for another reason. */
export function refusedAsList(stderr: string): string | null {
  const format = /\[([^\]@]+) @ [^\]]*\] Format not on whitelist/.exec(stderr)?.[1]?.trim();
  return format === undefined ? null : `it is "${format}", a playlist or another format that is not one media file by itself: only the file itself is opened`;
}

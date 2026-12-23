export declare const IMAGE_PROVENANCE_SUFFIX: ".provenance.json";
export declare const IMAGE_PROVENANCE_DIR: "assets/images";
export type { ImageProvenance, PictureCost, PictureFile } from "../bindings/ts/image-provenance.ts";
export declare function validateImageProvenance(doc: unknown): { code: string; path: string; message: string }[];

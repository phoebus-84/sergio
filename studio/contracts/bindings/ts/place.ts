/**
 * TypeScript bindings generated from place.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/place.schema.json
 * Auto-generated — do not edit directly.
 */

export type Slug = string;

export type PlaceName = string;

export type PlaceText = string;

export interface PlacePicture {
  /** A file of the place's own folder, by its path from there; no name on the way begins with a dot. */
  path: string;
  /** What it shows: from where, at what hour. */
  note?: string;
}

export type PlacePictures = PlacePicture[];

export type PlaceTags = string[];

export interface Place {
  apiVersion: "studio.video/v1alpha1";
  kind: "Place";
  /** The name of its folder. */
  id: Slug;
  name: PlaceName;
  text?: PlaceText;
  pictures?: PlacePictures;
  tags?: PlaceTags;
  createdAt?: string;
}

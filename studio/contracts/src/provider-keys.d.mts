// Type declarations for the providers' keys the engine reads (#238).

export declare const ARCHIVE_KEY_NAMES: readonly [
  "FREESOUND_API_KEY",
  "FREESOUND_API_TOKEN",
  "PEXELS_API_KEY",
  "PIXABAY_API_KEY",
  "UNSPLASH_ACCESS_KEY",
  "COVERR_KEY",
  "SMITHSONIAN_KEY",
  "JAMENDO_CLIENT_ID",
  "MAPILLARY_TOKEN",
];

export declare const FAL_KEY_NAME: "FAL_KEY";
export declare const ELEVENLABS_KEY_NAME: "ELEVENLABS_API_KEY";
export declare const ATLAS_KEY_NAME: "WLT_API_KEY";

export interface ProviderKey {
  /** The environment variable's name. */
  readonly name: string;
  /** Whose key it is. */
  readonly provider: string;
  /** What the engine does with it. */
  readonly purpose: string;
}

/** Every key the engine reads, by name. */
export declare const PROVIDER_KEYS: readonly ProviderKey[];

/** The names of PROVIDER_KEYS, in its order. */
export declare const PROVIDER_KEY_NAMES: readonly string[];

/** The providers whose key the gateway can check without the provider doing any work. */
export declare const CHECKABLE_PROVIDERS: readonly string[];

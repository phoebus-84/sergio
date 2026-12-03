/** One sound of a word, as far as a mouth is concerned. */
export interface Phone {
  /** The sound: a, e, i, o, u, a consonant, or one of ʃ ʒ tʃ dʒ ts dz ɲ ʎ θ ð ŋ ə j w. */
  p: string;
  /** Held longer: a doubled consonant, gn, gli. */
  long: boolean;
  vowel: boolean;
}

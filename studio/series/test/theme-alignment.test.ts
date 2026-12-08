// The channel theme contract (studio/contracts, ADR-0040) and the composer's
// look vocabulary (lib/look) describe the same shape on two sides of a
// boundary the composer may not cross (it never imports the contracts). This
// holds them together: a theme the contract accepts draws in every neutral
// kit — its look and its brand pass the kits' own props schemas.

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { BUNDLED_FAMILIES, KIT_VERSIONS } from "@av/remotion-composer";
import { BUNDLED_FONTS, validateChannelTheme, type ChannelTheme } from "@studio/contracts/src/channel-themes.mjs";

const require = createRequire(import.meta.url);
const themes: [string, ChannelTheme][] = [
  ["sample (contracts)", JSON.parse(readFileSync(require.resolve("@studio/contracts/fixtures/channel-theme/sample/themes/sample/1.0.0/theme.json"), "utf-8"))],
];
/** The neutral kits: those whose props take a look. */
const neutral = KIT_VERSIONS.filter((k) => k.examples.some((e) => "look" in e.props));

test("the contract allows exactly the font families the composer bundles", () => {
  assert.deepEqual(Object.keys(BUNDLED_FONTS).sort(), [...BUNDLED_FAMILIES].sort());
});

test("the only neutral kit the application keeps is the brand mark (a format's kits live in its library, ADR-0061)", () => {
  assert.deepEqual(neutral.map((k) => `${k.name}@${k.version}`).sort(), ["brand-mark@2.0.0"]);
});

for (const [name, theme] of themes) {
  test(`${name}: the contract accepts it`, () => {
    assert.deepEqual(validateChannelTheme(theme), []);
  });

  test(`${name}: its look draws in every neutral kit`, () => {
    for (const kit of neutral) {
      for (const example of kit.examples) {
        const result = kit.props.safeParse({ ...example.props, look: theme.look });
        assert.ok(result.success, `${kit.name}@${kit.version} ${example.id}: ${!result.success && JSON.stringify(result.error.issues)}`);
      }
    }
  });

  test(`${name}: its brand draws in brand-mark`, () => {
    const kit = KIT_VERSIONS.find((k) => k.name === "brand-mark" && k.version === "2.0.0")!;
    const brand = kit.props.safeParse({ look: theme.look, ...theme.brand });
    assert.ok(brand.success, `brand: ${!brand.success && JSON.stringify(brand.error.issues)}`);
  });
}

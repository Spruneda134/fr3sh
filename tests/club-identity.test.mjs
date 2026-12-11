import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import test from "node:test";

const source = await readFile(
  new URL("../src/lib/club-identity.ts", import.meta.url),
  "utf8",
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
});
const identityModule = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);
const { bootstrapKitPalette, mapEaKitPalette, packedRgbToHex } = identityModule;

test("packed RGB conversion preserves zero padding and valid boundaries", () => {
  assert.equal(packedRgbToHex(0), "#000000");
  assert.equal(packedRgbToHex(216428), "#034D6C");
  assert.equal(packedRgbToHex(0xffffff), "#FFFFFF");
});

test("missing kit fields remain unavailable rather than becoming black", () => {
  assert.equal(packedRgbToHex(undefined), null);
  assert.deepEqual(mapEaKitPalette({}).home, [null, null, null, null]);
});

test("invalid packed RGB values fail explicitly", () => {
  for (const invalid of [-1, 0x1000000, 1.5, "14356498"]) {
    assert.throws(() => packedRgbToHex(invalid), RangeError);
  }
});

test("bootstrap palettes preserve the supplied kit field order", () => {
  assert.deepEqual(bootstrapKitPalette.home, [
    "#090B0D",
    "#DB1012",
    "#E8A200",
    "#F2F2F2",
  ]);
  assert.deepEqual(bootstrapKitPalette.away, [
    "#133975",
    "#DB1012",
    "#F2F2F2",
    "#F2F2F2",
  ]);
});

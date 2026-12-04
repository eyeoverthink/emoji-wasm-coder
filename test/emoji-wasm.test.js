import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  VERSION,
  compileEmojiHtml,
  compileEmojiToWasm,
  runEmojiWasm,
  embedVariationSelectors,
  revealVariationSelectors,
  auditStegoCarriers,
  encodeTgca,
  decodeTgca,
  sealArtifactReceipt,
  verifyArtifactReceipt,
} from "../src/emoji-wasm-coder.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("Package parity: src/emoji-wasm-coder.js and docs/emoji-wasm-coder.js are byte-identical", () => {
  assert.equal(VERSION, "1.0.0");
  const a = fs.readFileSync(path.join(__dirname, "../src/emoji-wasm-coder.js"), "utf8");
  const b = fs.readFileSync(path.join(__dirname, "../docs/emoji-wasm-coder.js"), "utf8");
  assert.equal(a, b);
});

test("Emoji-to-HTML preserves text across modifier glyphs, expands custom macros & escapes XSS", () => {
  const src = '📦.hero > 1⃣ 🆙{Build with emoji} + 📄 🔎{© 2026 EYEOVERTHINK <script>alert(1)</script>} + 🚀';
  const compiled = compileEmojiHtml(src, { "🚀": "🃏{Custom Macro Card}" });
  assert.equal(compiled.ok, true);
  assert.equal(compiled.macrosApplied, 1);
  assert.ok(compiled.html.includes("Build with emoji"));
  assert.ok(compiled.html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!compiled.html.includes("<script>"));
  assert.ok(compiled.html.includes("Custom Macro Card"));
});

test("Emoji-to-WASM compiles real LEB128 binaries, passes static stack gate & executes via WebAssembly.instantiate()", async () => {
  const r1 = await runEmojiWasm("🔢6 🔢7 ✖️ 🔢10 ➕");
  assert.equal(r1.ok, true);
  assert.equal(r1.result, 52);
  assert.ok(r1.wasmHex.startsWith("0061736d01000000"));
  assert.ok(r1.wat.includes("(export \"main\")"));

  const r2 = await runEmojiWasm("🔢-5 🔢12 ➕ 🔢3 ✖");
  assert.equal(r2.result, 21);

  assert.throws(() => compileEmojiToWasm("➕"), /STATIC_STACK_UNDERFLOW/);
  assert.throws(() => compileEmojiToWasm("🔢1 🔢2"), /STATIC_STACK_IMBALANCE/);
});

test("Variation-Selector codec losslessly roundtrips UTF-8 bytes & TGCA codec + Ed25519 receipt verify", async () => {
  const secret = "SVA Zero-Trust Payload 🚀 2026";
  const emb = embedVariationSelectors("🧠", secret);
  const audit = auditStegoCarriers(emb.encodedText);
  assert.equal(audit.hasHiddenCarriers, true);
  assert.equal(audit.hiddenByteCount, emb.encodedByteLength);

  const rev = revealVariationSelectors(emb.encodedText);
  assert.equal(rev.secretText, secret);

  const tgca = encodeTgca("Dolphin5");
  const decoded = new TextDecoder().decode(decodeTgca(tgca));
  assert.equal(decoded, "Dolphin5");

  const receipt = await sealArtifactReceipt({ stegoBytes: rev.hiddenByteCount, tgca });
  assert.equal((await verifyArtifactReceipt(receipt)).ok, true);
  const bad = structuredClone(receipt);
  bad.payload.summary.stegoBytes = 999;
  assert.equal((await verifyArtifactReceipt(bad)).ok, false);
});

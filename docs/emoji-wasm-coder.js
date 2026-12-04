/**
 * emoji-wasm-coder.js
 * Zero-Dependency:
 * 1. Emoji -> Safe Escaped HTML Compiler (preserves text across modifier glyphs + custom macros)
 * 2. Emoji -> Real LEB128 WebAssembly 1.0 (.wasm) + WAT Compiler & Static Stack Verifier
 * 3. Lossless Unicode Variation-Selector Codec (U+FE00..FE0F / U+E0100..E01EF) + Audit
 * 4. Lossless 2-bit TGCA Binary Codec + WebCrypto SHA-256 & Ed25519 Signed Receipts
 *
 * SPDX-License-Identifier: Apache-2.0
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const VERSION = "1.0.0";

const TGCA_ALPHABET = ["T", "G", "C", "A"];
const TGCA_LOOKUP = Object.freeze({ T: 0, G: 1, C: 2, A: 3 });

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

function bytesToBase64(bytes) {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64) {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// =========================================================================
// 1. EMOJI -> SAFE HTML COMPILER (fixes modifier-before-{text} bug)
// =========================================================================

const TAG_DEFS = new Map([
  ["📦", { tag: "div", defaultClass: "box" }],
  ["1️⃣", { tag: "h1", defaultClass: "title" }],
  ["1⃣", { tag: "h1", defaultClass: "title" }],
  ["2️⃣", { tag: "h2", defaultClass: "subtitle" }],
  ["2⃣", { tag: "h2", defaultClass: "subtitle" }],
  ["📄", { tag: "p", defaultClass: "copy" }],
  ["🔘", { tag: "button", defaultClass: "btn" }],
  ["🃏", { tag: "article", defaultClass: "card" }],
  ["➖", { tag: "hr", selfClosing: true, defaultClass: "divider" }],
]);

const MOD_CLASSES = new Map([
  ["🆙", "mod-large"],
  ["🎨", "mod-accent"],
  ["🔎", "mod-muted"],
  ["✨", "mod-glow"],
]);

function normalizeEmojiKeys(s) {
  return String(s).replace(/\uFE0F/g, "");
}

function expandCustomMacros(source, customMacros = {}) {
  let out = String(source || "");
  let macrosApplied = 0;
  for (const [glyph, expansion] of Object.entries(customMacros)) {
    if (!glyph) continue;
    if (out.includes(glyph)) {
      out = out.split(glyph).join(String(expansion));
      macrosApplied += 1;
    }
  }
  return { expanded: out, macrosApplied };
}

function tokenizeEmojiDsl(input) {
  const s = normalizeEmojiKeys(input);
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    if (/\s/.test(s[i])) {
      i += 1;
      continue;
    }
    if (s[i] === ">" || s[i] === "+") {
      tokens.push({ type: "op", value: s[i] });
      i += 1;
      continue;
    }
    if (s[i] === ".") {
      let cls = "";
      i += 1;
      while (i < s.length && /[a-zA-Z0-9_-]/.test(s[i])) cls += s[i++];
      if (cls) tokens.push({ type: "class", value: cls });
      continue;
    }
    if (s[i] === "{") {
      i += 1;
      let text = "";
      let depth = 1;
      while (i < s.length && depth > 0) {
        if (s[i] === "{") depth += 1;
        else if (s[i] === "}") depth -= 1;
        if (depth > 0) text += s[i];
        i += 1;
      }
      tokens.push({ type: "text", value: text });
      continue;
    }
    // Check 2-char keycap tags (1⃣, 2⃣) before 1 codepoint
    if ((s[i] === "1" || s[i] === "2") && s[i + 1] === "\u20E3") {
      tokens.push({ type: "tag", value: s.slice(i, i + 2) });
      i += 2;
      continue;
    }
    const cp = s.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    i += ch.length;
    if (TAG_DEFS.has(ch)) {
      tokens.push({ type: "tag", value: ch });
    } else if (MOD_CLASSES.has(ch)) {
      tokens.push({ type: "mod", value: ch });
    }
  }
  return tokens;
}

export function compileEmojiHtml(source, customMacros = {}) {
  if (typeof source !== "string" || !source.trim()) {
    throw new Error("EMPTY_EMOJI_HTML_SOURCE");
  }
  const { expanded, macrosApplied } = expandCustomMacros(source, customMacros);
  const tokens = tokenizeEmojiDsl(expanded);

  let pos = 0;
  let nodeCount = 0;

  function parseNode() {
    if (pos >= tokens.length || tokens[pos].type !== "tag") {
      throw new Error("SYNTAX_ERROR: expected an element glyph (e.g. 📦, 1️⃣, 📄, 🔘, 🃏)");
    }
    const tagToken = tokens[pos++];
    const def = TAG_DEFS.get(tagToken.value);
    const classes = [def.defaultClass];
    let text = "";

    // Consume ANY sequence of .class, style modifiers, and {text} in any order!
    while (pos < tokens.length && (tokens[pos].type === "class" || tokens[pos].type === "mod" || tokens[pos].type === "text")) {
      const t = tokens[pos++];
      if (t.type === "class") classes.push(escapeHtml(t.value));
      else if (t.type === "mod") classes.push(MOD_CLASSES.get(t.value));
      else if (t.type === "text") text += (text ? " " : "") + t.value;
    }

    const children = [];
    if (pos < tokens.length && tokens[pos].type === "op" && tokens[pos].value === ">") {
      pos += 1;
      children.push(parseSequence());
    }
    nodeCount += 1;
    return { def, classes, text, children };
  }

  function parseSequence() {
    const list = [parseNode()];
    while (pos < tokens.length && tokens[pos].type === "op" && tokens[pos].value === "+") {
      pos += 1;
      list.push(parseNode());
    }
    return list;
  }

  function renderNode(n) {
    const attr = `class="${n.classes.join(" ")}"`;
    if (n.def.selfClosing) return `<${n.def.tag} ${attr} />`;
    const innerText = n.text ? escapeHtml(n.text) : "";
    const innerKids = n.children.flat().map(renderNode).join("");
    return `<${n.def.tag} ${attr}>${innerText}${innerKids}</${n.def.tag}>`;
  }

  const rootNodes = parseSequence();
  const html = rootNodes.map(renderNode).join("\n");
  const fullDocument = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><style>body{margin:0;padding:12px;background:#070c15;color:#e2e8f0;font-family:system-ui,sans-serif}.box{padding:12px;border:1px solid #1e2d44;border-radius:10px;background:#0d1626}.card{padding:10px 12px;border:1px solid #38bdf8;border-radius:8px;background:#081528;margin-top:8px}.title{margin:0 0 6px;color:#38bdf8}.subtitle{margin:6px 0;color:#c084fc}.copy{margin:6px 0}.btn{background:#15803d;color:#fff;border:0;border-radius:6px;padding:6px 10px;font-weight:600}.mod-large{font-size:1.45rem;letter-spacing:0.01em}.mod-accent{color:#38bdf8}.mod-muted{color:#94a3b8;font-size:0.88rem}.mod-glow{text-shadow:0 0 8px rgba(56,189,248,0.65)}</style></head><body>${html}</body></html>`;

  return {
    ok: true,
    html,
    fullDocument,
    nodeCount,
    macrosApplied,
  };
}

// =========================================================================
// 2. EMOJI -> REAL LEB128 WEBASSEMBLY (.wasm) + WAT COMPILER
// =========================================================================

function encodeUnsignedLeb128(value) {
  let v = value >>> 0;
  const out = [];
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
  return out;
}

function encodeSignedLeb128(value) {
  let v = value | 0;
  const out = [];
  let more = true;
  while (more) {
    let b = v & 0x7f;
    v >>= 7;
    if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) {
      more = false;
    } else {
      b |= 0x80;
    }
    out.push(b);
  }
  return out;
}

function withLength(bytes) {
  return [...encodeUnsignedLeb128(bytes.length), ...bytes];
}

function encodeSection(id, payload) {
  return [id, ...withLength(payload)];
}

const WASM_BINARY_OPS = Object.freeze({
  "➕": { opcode: 0x6a, wat: "i32.add" },
  "➖": { opcode: 0x6b, wat: "i32.sub" },
  "✖": { opcode: 0x6c, wat: "i32.mul" },
  "➗": { opcode: 0x6d, wat: "i32.div_s" },
  "📐": { opcode: 0x6f, wat: "i32.rem_s" },
  "🔀": { opcode: 0x73, wat: "i32.xor" },
  "🧲": { opcode: 0x71, wat: "i32.and" },
  "🔗": { opcode: 0x72, wat: "i32.or" },
});

export function compileEmojiToWasm(source) {
  if (typeof source !== "string" || !source.trim()) {
    throw new Error("EMPTY_WASM_EMOJI_SOURCE");
  }
  const clean = normalizeEmojiKeys(source).trim();
  const rawTokens = clean.split(/\s+/);
  const ops = [];
  let stackDepth = 0;

  for (const tok of rawTokens) {
    const pushMatch = tok.match(/^(?:🔢|push:?)?(-?\d+)$/u);
    if (pushMatch) {
      const val = Number.parseInt(pushMatch[1], 10);
      if (!Number.isSafeInteger(val) || val < -2147483648 || val > 2147483647) {
        throw new Error(`I32_OUT_OF_RANGE: '${tok}'`);
      }
      ops.push({ kind: "const", value: val });
      stackDepth += 1;
      continue;
    }
    const bin = WASM_BINARY_OPS[tok];
    if (bin) {
      if (stackDepth < 2) {
        throw new Error(`STATIC_STACK_UNDERFLOW: '${tok}' requires 2 operands, stack depth=${stackDepth}`);
      }
      ops.push({ kind: "bin", glyph: tok, ...bin });
      stackDepth -= 1;
      continue;
    }
    throw new Error(`UNKNOWN_WASM_EMOJI_OPCODE: '${tok}'`);
  }

  if (stackDepth !== 1) {
    throw new Error(`STATIC_STACK_IMBALANCE: final stack depth must be 1, got ${stackDepth}`);
  }

  const bodyInstr = [];
  const watLines = ["(module", '  (func (export "main") (result i32)'];
  for (const op of ops) {
    if (op.kind === "const") {
      bodyInstr.push(0x41, ...encodeSignedLeb128(op.value));
      watLines.push(`    i32.const ${op.value}`);
    } else {
      bodyInstr.push(op.opcode);
      watLines.push(`    ${op.wat}`);
    }
  }
  bodyInstr.push(0x0b); // end
  watLines.push("  )", ")");

  const typeSec = encodeSection(1, [0x01, 0x60, 0x00, 0x01, 0x7f]);
  const funcSec = encodeSection(3, [0x01, 0x00]);
  const exportName = textEncoder.encode("main");
  const exportSec = encodeSection(7, [0x01, ...withLength(Array.from(exportName)), 0x00, 0x00]);
  const funcBody = [0x00, ...bodyInstr]; // 0 locals
  const codeSec = encodeSection(10, [0x01, ...withLength(funcBody)]);
  const secName = textEncoder.encode("emoji.source");
  const srcBytes = textEncoder.encode(clean);
  const customSec = encodeSection(0, [...withLength(Array.from(secName)), ...srcBytes]);

  const wasmBytes = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...typeSec,
    ...funcSec,
    ...exportSec,
    ...codeSec,
    ...customSec,
  ]);

  return {
    ok: true,
    wasmBytes,
    wasmHex: bytesToHex(wasmBytes),
    wat: watLines.join("\n"),
    instructionCount: ops.length,
  };
}

export async function runEmojiWasm(source) {
  const compiled = compileEmojiToWasm(source);
  const { instance } = await WebAssembly.instantiate(compiled.wasmBytes, {});
  const result = instance.exports.main();
  return {
    ...compiled,
    result,
  };
}

// =========================================================================
// 3. UNICODE VARIATION-SELECTOR STEGANOGRAPHY CODEC + AUDITOR
// =========================================================================

export function embedVariationSelectors(carrierText, secretText) {
  if (typeof carrierText !== "string" || !carrierText) {
    throw new Error("EMPTY_CARRIER_TEXT");
  }
  const secretBytes = textEncoder.encode(String(secretText ?? ""));
  const carriers = [];
  for (const byte of secretBytes) {
    const cp = byte < 16 ? 0xfe00 + byte : 0xe0100 + (byte - 16);
    carriers.push(String.fromCodePoint(cp));
  }
  const firstCp = carrierText.codePointAt(0);
  const head = String.fromCodePoint(firstCp);
  const tail = carrierText.slice(head.length);
  return {
    encodedText: head + carriers.join("") + tail,
    encodedByteLength: secretBytes.length,
    totalCodePoints: Array.from(head + carriers.join("") + tail).length,
  };
}

export function revealVariationSelectors(encodedText) {
  const bytes = [];
  for (const ch of String(encodedText ?? "")) {
    const cp = ch.codePointAt(0);
    if (cp >= 0xfe00 && cp <= 0xfe0f) {
      bytes.push(cp - 0xfe00);
    } else if (cp >= 0xe0100 && cp <= 0xe01ef) {
      bytes.push(cp - 0xe0100 + 16);
    }
  }
  const rawBytes = new Uint8Array(bytes);
  return {
    hiddenByteCount: rawBytes.length,
    secretText: textDecoder.decode(rawBytes),
    bytes: rawBytes,
  };
}

export function auditStegoCarriers(text) {
  const rev = revealVariationSelectors(text);
  return {
    hasHiddenCarriers: rev.hiddenByteCount > 0,
    hiddenByteCount: rev.hiddenByteCount,
    carrierPreview: String(text ?? "").slice(0, 12),
  };
}

// =========================================================================
// 4. 2-BIT TGCA DNA <-> BINARY CODEC & ED25519 RECEIPTS
// =========================================================================

export function encodeTgca(input) {
  const bytes = input instanceof Uint8Array ? input : textEncoder.encode(String(input ?? ""));
  const chars = new Array(bytes.length * 4);
  let pos = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    chars[pos++] = TGCA_ALPHABET[(b >>> 6) & 0x03];
    chars[pos++] = TGCA_ALPHABET[(b >>> 4) & 0x03];
    chars[pos++] = TGCA_ALPHABET[(b >>> 2) & 0x03];
    chars[pos++] = TGCA_ALPHABET[b & 0x03];
  }
  return chars.join("");
}

export function decodeTgca(seq) {
  const clean = String(seq ?? "").trim().toUpperCase();
  if (clean.length % 4 !== 0) {
    throw new Error(`TGCA sequence length (${clean.length}) must be divisible by 4`);
  }
  const out = new Uint8Array(clean.length / 4);
  for (let i = 0; i < out.length; i++) {
    let b = 0;
    for (let k = 0; k < 4; k++) {
      const code = TGCA_LOOKUP[clean[i * 4 + k]];
      if (code === undefined) throw new Error(`Invalid TGCA base '${clean[i * 4 + k]}'`);
      b = (b << 2) | code;
    }
    out[i] = b;
  }
  return out;
}

export async function sealArtifactReceipt(summaryObj, options = {}) {
  const issuedAt = options.issuedAt || new Date().toISOString();
  const keyPair =
    options.keyPair ||
    (await globalThis.crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]));
  const payload = {
    schema: "emoji-wasm-coder/1",
    issuedAt,
    summary: summaryObj,
  };
  const digest = await globalThis.crypto.subtle.digest("SHA-256", textEncoder.encode(JSON.stringify(payload)));
  payload.sha256Hex = bytesToHex(new Uint8Array(digest));
  const sig = new Uint8Array(
    await globalThis.crypto.subtle.sign("Ed25519", keyPair.privateKey, textEncoder.encode(JSON.stringify(payload))),
  );
  const spki = new Uint8Array(await globalThis.crypto.subtle.exportKey("spki", keyPair.publicKey));
  return {
    payload,
    signatureB64: bytesToBase64(sig),
    publicKeySpkiB64: bytesToBase64(spki),
    edFxTag: `ED-FX:${bytesToHex(sig.slice(0, 8)).toUpperCase()}`,
  };
}

export async function verifyArtifactReceipt(receipt) {
  if (!receipt || !receipt.payload || receipt.payload.schema !== "emoji-wasm-coder/1") {
    return { ok: false, error: "INVALID_RECEIPT_SCHEMA" };
  }
  try {
    const pub = await globalThis.crypto.subtle.importKey(
      "spki",
      base64ToBytes(receipt.publicKeySpkiB64),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const sigValid = await globalThis.crypto.subtle.verify(
      "Ed25519",
      pub,
      base64ToBytes(receipt.signatureB64),
      textEncoder.encode(JSON.stringify(receipt.payload)),
    );
    return { ok: sigValid, signatureValid: sigValid };
  } catch (err) {
    return { ok: false, signatureValid: false, error: err.message };
  }
}

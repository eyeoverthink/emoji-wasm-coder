# Emoji WASM Coder (`v1.0.0`)

[![CI](https://github.com/eyeoverthink/emoji-wasm-coder/actions/workflows/ci.yml/badge.svg)](https://github.com/eyeoverthink/emoji-wasm-coder/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Zero-dependency, **100% offline** hardening & unification of `emoji__Emoji-Coder-Final.html` + `dolphin__Dolphin-Plasmid-5-Nodes-Real.html`:

- **Live Studio:** https://eyeoverthink.github.io/emoji-wasm-coder/
- **Repository:** https://github.com/eyeoverthink/emoji-wasm-coder (`v1.0.0`, Apache-2.0)

## Modules & Fixes

1. **Emoji -> Safe Escaped HTML (`compileEmojiHtml`):** Preserves inner text when style modifiers appear before `{text}` (e.g., `1⃣ 🆙{Build with Emoji}`), expands user macros, and HTML-escapes text/classes to block XSS.
2. **Emoji -> Real LEB128 `.wasm` & WAT Compiler (`compileEmojiToWasm` / `runEmojiWasm`):** Stack-checked (`STATIC_STACK_UNDERFLOW` / `IMBALANCE`) emitter producing valid WebAssembly 1.0 binaries (`00 61 73 6d`) executed live via `WebAssembly.instantiate()`.
3. **Variation-Selector & 2-Bit `TGCA` Codecs + Ed25519 Receipts:** Lossless UTF-8 byte hiding (`U+FE00..FE0F` + `U+E0100..E01EF`), `TGCA` DNA roundtrip, and WebCrypto SHA-256 + Ed25519 signing.

## Quick Start

```bash
npm test
```

## License

Apache-2.0 — see [LICENSE](LICENSE).

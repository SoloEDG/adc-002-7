# adc-002 Chunk Protocol Workbench

Local run

```bash
npm ci
npm run dev
```

Container run

```bash
docker compose up --build
```

The parser accepts UTF-8 JSON Lines input and lets you compare deterministic byte chunk boundaries.

## Framing rule (v2)

- A record ends **only at an LF byte (`0x0A`) outside a JSON string**.
- A newline inside a string must be encoded as the two characters `\n`
  (`0x5C 0x6E`); nested objects/arrays obey the same rule and never contain
  a literal LF.
- Escaped quotes (`\"`) do not close the string early; `\\` correctly leaves
  the following quote as the real closing quote.
- A literal LF inside a string is reported as `RAW_LF_IN_STRING` with the exact
  byte offset and `L: C` position. The damaged frame is rejected at the next
  LF boundary, a `RECOVERY · RESYNC` trace row marks the next complete byte
  boundary, and the following record keeps parsing.

The framer is byte-oriented and stateful across chunk feeds, so results and
failure positions are identical for every chunk size (verified for 1..64).

## Verification

```bash
npm run typecheck   # strict TypeScript
npm run build       # production bundle
npm run verify      # four required inputs (plain / escaped quotes / nested /
                     # illegal literal LF) across chunk sizes 1..64, with exact
                     # failure and recovery position assertions and trace dump
node scripts/smoke-ssr.mjs   # render the real <App/> to string and assert UI
```

In the workbench, use the **四项核验** tab for the four-suite report and the
**四种核验输入** buttons above the editor to load each case into the stream
view. The **状态机轨迹** tab shows `OFFSET / 位置 L:C / LEN / STATE / DETAIL`,
with the error row highlighted in red and the recovery row in green.

See [VERIFICATION.md](./VERIFICATION.md) for the full evidence, exact failure
positions (`byte 76 · L2:C42`) and recovery boundary (`byte 89 · L4:C1`) of the
illegal literal-LF fixture.

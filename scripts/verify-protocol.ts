// ADC-002 protocol verification — run with:
//   node --experimental-strip-types scripts/verify-protocol.ts
//
// Exercises the REAL parser in src/domain.ts against the four required inputs
// (plain text / escaped quotes / nested objects / illegal literal LF), checks
// chunk-boundary invariance for every chunk size 1..64, asserts exact failure
// and recovery byte positions, and dumps the size=1 state-machine trace so the
// error line and recovery state can be reviewed.

import { parseChunks, verifyFixtures, FIXTURES } from '../src/domain.ts'
import type { ParseResult, ParseFailure } from '../src/domain.ts'

let failedChecks = 0

function check(condition: boolean, label: string, detail?: unknown): void {
  if (condition) {
    console.log(`    ✓ ${label}`)
  } else {
    failedChecks += 1
    console.error(`    ✗ ${label}`)
    if (detail !== undefined) console.error('      detail:', JSON.stringify(detail, null, 2))
  }
}

function visible(text: string): string {
  return text.replaceAll('\\', '⟨BS⟩').replaceAll('\n', '⟨LF⟩\n')
}

function dumpTrace(title: string, result: ParseResult, eventsOnly = false): void {
  console.log(`    ── trace (${title}) ─────────────────────────────────`)
  for (const row of result.trace) {
    if (eventsOnly && row.kind === 'chunk') continue
    const pos = row.line !== undefined ? `L${String(row.line).padStart(2, '0')}:C${String(row.column ?? 1).padStart(3, '0')}` : '      —      '
    console.log(
      `    ${String(row.offset).padStart(5, '0')}  ${pos}  len=${String(row.bytes).padStart(3)}  [${(row.kind ?? 'chunk').padEnd(8)}] ${row.state.padEnd(34)} ${row.output}`,
    )
  }
  console.log('    ─────────────────────────────────────────────────────')
}

function canonical(result: ParseResult): string {
  return result.canonical
}

console.log('================================================================')
console.log(' ADC-002 · escaped-delimiter JSONL verification')
console.log('================================================================')

// ---------------------------------------------------------------------------
// 1. The UI suite runner (four fixtures × 11 declared chunk sizes)
// ---------------------------------------------------------------------------
const reports = verifyFixtures()
for (const report of reports) {
  console.log(`\n■ fixture ${report.def.id} — ${report.def.label}  =>  ${report.pass ? 'PASS' : 'FAIL'}`)
  console.log(`  ${report.def.brief}`)
  console.log(`  input (⟨BS⟩ = backslash, ⟨LF⟩ = real 0x0A):`)
  for (const line of visible(report.def.input).split('\n')) console.log(`    | ${line}`)
  for (const line of report.checks) check(line.ok, line.label)
  check(report.pass, 'suite report overall pass')
  dumpTrace(`chunkSize=1 events`, report.primary, true)
}

// ---------------------------------------------------------------------------
// 2. Exhaustive chunk-size invariance 1..64 for every fixture
// ---------------------------------------------------------------------------
console.log('\n■ exhaustive chunk-boundary invariance (sizes 1..64)')
for (const fixture of FIXTURES) {
  const base = canonical(parseChunks(fixture.input, 1))
  const diverging: number[] = []
  let maxTrace = 0
  for (let size = 1; size <= 64; size += 1) {
    const result = parseChunks(fixture.input, size)
    if (canonical(result) !== base) diverging.push(size)
    maxTrace = Math.max(maxTrace, result.trace.length)
  }
  check(diverging.length === 0, `${fixture.id}: canonical identical for chunk sizes 1..64 (trace rows up to ${maxTrace})`, { diverging })
}

// ---------------------------------------------------------------------------
// 3. Fixture 4 deep-dive: exact independent position accounting + recovery
// ---------------------------------------------------------------------------
console.log('\n■ raw-LF fixture deep dive (independent byte accounting)')
const raw = FIXTURES.find((f) => f.id === 'rawLf')!
const enc = new TextEncoder()
const bytes = enc.encode(raw.input)
const lfOffsets: number[] = []
bytes.forEach((b, i) => {
  if (b === 0x0a) lfOffsets.push(i)
})
console.log(`  total bytes=${bytes.length}; all LF offsets=${JSON.stringify(lfOffsets)}`)
// Physical lines and their byte spans.
const lineSpans: { line: number; start: number; end: number; text: string }[] = []
let start = 0
let lineNo = 1
for (const off of lfOffsets) {
  lineSpans.push({ line: lineNo, start, end: off, text: new TextDecoder().decode(bytes.slice(start, off)) })
  start = off + 1
  lineNo += 1
}
if (start < bytes.length) lineSpans.push({ line: lineNo, start, end: bytes.length, text: new TextDecoder().decode(bytes.slice(start)) })
for (const span of lineSpans) console.log(`  L${span.line} bytes [${span.start},${span.end}) ${JSON.stringify(span.text)}`)

const rawResult = parseChunks(raw.input, 1)
const failure: ParseFailure | undefined = rawResult.failures[0]
const illegalLf = lfOffsets[1] // second LF overall is the one inside the bad string
check(lfOffsets.length === 4, 'fixture has exactly four LF bytes (record1 end, illegal in-string, bad-record end, final)')
check(illegalLf === failure?.byteOffset, `primary failure byteOffset == illegal LF offset ${illegalLf}`, { failure })
check(failure?.line === 2 && failure.column === enc.encode(lineSpans[1].text).length + 1, `failure located at L2:C${failure?.column} (byte column of the illegal LF)`, failure)
check(failure?.kind === 'RAW_LF_IN_STRING', 'failure kind RAW_LF_IN_STRING')
check(failure?.recoveryAt === lfOffsets[2] + 1, `recovery boundary = byte ${lfOffsets[2] + 1} (after the next LF, L4:C1)`, failure)
check(failure?.recoveryLine === 4 && failure.recoveryColumn === 1, 'recovery state located at L4:C1')
check(rawResult.records.length === 2, `two valid records recovered (got ${rawResult.records.length})`, rawResult.records)
check(JSON.stringify(rawResult.records[0]) === JSON.stringify({ id: 1, kind: 'before', ok: true }), 'record before the error intact')
check(JSON.stringify(rawResult.records[1]) === JSON.stringify({ id: 3, kind: 'after', ok: true }), 'record AFTER the error parsed at complete byte boundary', rawResult.records[1])
const errRowIndex = rawResult.trace.findIndex((r) => r.kind === 'error' && r.offset === illegalLf)
const recRowIndex = rawResult.trace.findIndex((r) => r.kind === 'recovery' && r.offset === lfOffsets[2] + 1)
check(errRowIndex >= 0 && recRowIndex > errRowIndex, 'trace orders ERROR(raw LF) before RECOVERY(resync)', { errRowIndex, recRowIndex })
// Every chunk size must recover the same after-record.
for (let size = 1; size <= 64; size += 1) {
  const r = parseChunks(raw.input, size)
  const ok = r.records.length === 2 && JSON.stringify(r.records[1]) === JSON.stringify({ id: 3, kind: 'after', ok: true }) && r.failures[0]?.byteOffset === illegalLf
  if (!ok) {
    check(false, `rawLf recovery under chunk size ${size}`, { size, records: r.records, failures: r.failures })
    break
  }
}
check(true, 'rawLf recovery + position stable for every chunk size 1..64')
dumpTrace('rawLf chunkSize=1 events', rawResult, true)

// ---------------------------------------------------------------------------
// 4. Targeted micro-cases for the escape state machine
// ---------------------------------------------------------------------------
console.log('\n■ targeted escape micro-cases')

// 4a. Legal escaped newline (backslash + n, two protocol chars) is NOT a LF byte.
{
  const input = '{"a":"x\\ny"}\n' // TS source \\n -> protocol bytes \ n ; trailing \n -> real LF
  const r = parseChunks(input, 1)
  check(r.failures.length === 0, 'legal \\n escape accepted (no failure)', r.failures)
  check(r.records[0]?.a === 'x\ny', 'escaped \\n decodes to a real newline inside the value', r.records[0])
}

// 4b. Escaped quotes do not close the string early.
{
  const input = '{"a":"he \\"q\\" said","b":2}\n' // protocol: he \"q\" said
  const r = parseChunks(input, 3) // odd chunk alignment on purpose
  check(r.failures.length === 0, 'escaped quotes parse without early string close', r.failures)
  check(r.records[0]?.a === 'he "q" said' && r.records[0]?.b === 2, 'value and following key intact', r.records[0])
}

// 4c. Escaped backslash immediately before the closing quote: \\" closes.
{
  const input = '{"a":"tail\\\\"}\n' // protocol bytes: "tail\\"  (two backslashes then quote)
  const r = parseChunks(input, 2)
  check(r.failures.length === 0, '\\\\ + closing quote handled correctly', r.failures)
  check(r.records[0]?.a === 'tail\\', 'decoded value ends with one backslash', r.records[0])
}

// 4d. Illegal raw LF followed by a valid record, byte-by-byte feeding.
{
  const input = '{"a":"bad\nx"}\n{"b":1}\n' // real LF inside string
  const r = parseChunks(input, 1)
  check(r.failures.length === 1 && r.failures[0].kind === 'RAW_LF_IN_STRING', 'micro raw-LF detected', r.failures)
  check(r.records.length === 1 && r.records[0]?.b === 1, 'next record after micro error recovered', r.records)
  check(r.failures[0]?.recoveryAt === input.indexOf('{"b":1}'), `recovery boundary points at the next record start (byte ${input.indexOf('{"b":1}')})`, r.failures[0])
}

// 4e. JSON syntax error in a well-framed line also recovers to the next line.
{
  const input = '{"a":}\n{"ok":true}\n'
  const r = parseChunks(input, 5)
  check(r.failures.length === 1 && r.failures[0].kind === 'JSON_PARSE', 'malformed JSON frame reported', r.failures)
  check(r.records.length === 1 && r.records[0]?.ok === true, 'record after JSON error parsed', r.records)
  check(r.failures[0]?.recoveryAt !== null, 'JSON error carries recovery boundary', r.failures[0])
}

// 4f. Truncated tail (no terminating LF) stays TRUNCATED and earlier records survive.
{
  const input = '{"a":1}\n{"b":2}'
  const r = parseChunks(input, 4)
  check(r.records.length === 1 && r.records[0]?.a === 1, 'record before truncated tail parsed', r.records)
  check(r.failures.length === 1 && r.failures[0].kind === 'TRUNCATED', 'tail reported TRUNCATED', r.failures)
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log('\n================================================================')
if (failedChecks === 0) {
  console.log(' ALL VERIFICATION CHECKS PASSED')
  console.log(` - ${FIXTURES.length} required fixtures × ${reports[0].runs.length} chunk sizes in suite`)
  console.log(' - exhaustive chunk sizes 1..64 invariance for all fixtures')
  console.log(' - exact failure positions and recovery boundaries asserted')
  console.log(' - escape state-machine micro-cases + error recovery cases passed')
  console.log('================================================================')
  process.exit(0)
} else {
  console.error(` VERIFICATION FAILED: ${failedChecks} check(s) failed`)
  console.error('================================================================')
  process.exit(1)
}

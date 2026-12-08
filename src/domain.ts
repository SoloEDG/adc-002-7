// ADC-002 · Chunk Protocol Workbench
//
// Framing rule (v2): a JSON Lines record ends ONLY at an LF byte (0x0A) that
// lies outside a JSON string. Inside a string, a newline must be encoded as
// the two protocol characters backslash + 'n' (0x5C 0x6E); a literal LF byte
// inside a string (including inside nested objects/arrays) is a protocol
// violation. Escaped quotes (\" = 0x5C 0x22) must not close the string, and
// an escaped backslash (\\) must not leave the following quote mis-read.
//
// The scanner is byte-oriented and stateful across chunk feeds, so feeding
// the same bytes in any chunk size yields identical records and identical
// failure positions. UTF-8 multibyte bytes are all >= 0x80 and can never
// collide with the ASCII framing bytes (0x0A / 0x22 / 0x5C), so scanning at
// byte level is safe while complete frames are decoded with fatal UTF-8.

export type ParsedRecord = { type: string; [key: string]: unknown }

export type TraceKind = 'chunk' | 'frame' | 'error' | 'recovery' | 'end'
export type TraceTone = 'ok' | 'warn' | 'error' | 'muted' | 'recovery'

export type TraceRow = {
  /** Primary global byte offset for the row (chunk start / delimiter / failure). */
  offset: number
  /** Byte count associated with the row (chunk length or frame span). */
  bytes: number
  state: string
  output: string
  kind?: TraceKind
  /** 1-based physical line (LF counts as a line terminator). */
  line?: number
  /** 1-based byte column within the physical line. */
  column?: number
  tone?: TraceTone
}

export type ParseFailureKind = 'RAW_LF_IN_STRING' | 'JSON_PARSE' | 'BAD_UTF8' | 'TRUNCATED'

export type ParseFailure = {
  kind: ParseFailureKind
  message: string
  /** Exact byte position of the offending byte (the illegal LF, parse point, or EOF). */
  byteOffset: number
  line: number
  column: number
  /** Byte range of the rejected frame: [frameStart, frameEnd). */
  frameStart: number
  frameEnd: number
  /** Next complete byte boundary where the framer resynchronized (null at EOF). */
  recoveryAt: number | null
  recoveryLine: number | null
  recoveryColumn: number | null
  jsonMessage?: string
}

export type ParseResult = {
  records: ParsedRecord[]
  trace: TraceRow[]
  error: string | null
  failures: ParseFailure[]
  decoded: string
  byteLength: number
  /** Chunk-size-independent canonical signature of records + failure positions. */
  canonical: string
}

// ---------------------------------------------------------------------------
// Protocol constants and the four verification fixtures
// ---------------------------------------------------------------------------

const LF = '\n' // real LF character -> encoded as the single byte 0x0A
const BS = '\\' // one runtime backslash character (source file writes '\\')
const ESC_N = BS + 'n' // legal in-string newline escape: two chars \ n
const ESC_Q = BS + '"' // escaped quote: two chars \ "
const ESC_BS = BS + BS // escaped backslash: two chars \ \

export type FixtureId = 'plain' | 'escapedQuote' | 'nested' | 'rawLf'

export type FixtureExpectation = {
  records: number
  failures: number
  values?: unknown[]
  failureKind?: ParseFailureKind
  rawLf?: { offset: number; line: number; column: number }
  recovery?: { at: number; line: number; column: number }
  beforeRecord?: unknown
  afterRecord?: unknown
}

export type FixtureDef = {
  id: FixtureId
  label: string
  title: string
  brief: string
  /** Raw protocol text placed into the editor (real LFs only at record ends,
   *  or — for the illegal case — one real LF inside a string). */
  input: string
  expect: FixtureExpectation
}

const encoder = new TextEncoder()
const byteLengthOf = (text: string): number => encoder.encode(text).length

// Fixture 1 — ordinary plain-text records (CJK + emoji, no escapes).
const plainInput = [
  '{"id":1,"kind":"plain","text":"hello 普通文本"}',
  '{"id":2,"kind":"plain","text":"second record 第二条记录"}',
  '{"id":3,"kind":"plain","text":"UTF-8 字节与 emoji ☕"}',
].join(LF) + LF

const plainValues = [
  { id: 1, kind: 'plain', text: 'hello 普通文本' },
  { id: 2, kind: 'plain', text: 'second record 第二条记录' },
  { id: 3, kind: 'plain', text: 'UTF-8 字节与 emoji ☕' },
]

// Fixture 2 — escaped quotes must not close strings early; escaped
// backslashes must not protect the following closing quote.
const escapedQuoteInput = [
  '{"id":1,"kind":"escaped-quote","text":"he said ' + ESC_Q + 'hi' + ESC_Q + ' and left"}',
  '{"id":2,"kind":"escaped-quote","path":"C:' + ESC_BS + 'dir' + ESC_BS + 'file","note":"quote ' + ESC_Q + 'Q' + ESC_Q + ' end"}',
  '{"id":3,"kind":"escaped-quote","tail":"ends with backslash ' + ESC_BS + '","nl":"a' + ESC_N + 'b ' + ESC_Q + 'x' + ESC_Q + '"}',
].join(LF) + LF

const escapedQuoteValues = [
  { id: 1, kind: 'escaped-quote', text: 'he said "hi" and left' },
  { id: 2, kind: 'escaped-quote', path: 'C:\\dir\\file', note: 'quote "Q" end' },
  { id: 3, kind: 'escaped-quote', tail: 'ends with backslash \\', nl: 'a\nb "x"' },
]

// Fixture 3 — deeply nested objects/arrays; escapes live inside nested strings.
const nestedInput = [
  '{"id":1,"kind":"nested","outer":{"inner":{"value":42,"flag":true},"list":[1,2,{"k":"v"}]},"text":"deep ' + ESC_N + ' line ' + ESC_Q + 'q' + ESC_Q + '"}',
  '{"id":2,"kind":"nested","obj":{"a":{"b":{"c":"深度嵌套"}}},"arr":[{"x":1},{"x":2}],"ok":false}',
].join(LF) + LF

const nestedValues = [
  {
    id: 1,
    kind: 'nested',
    outer: { inner: { value: 42, flag: true }, list: [1, 2, { k: 'v' }] },
    text: 'deep \n line "q"',
  },
  { id: 2, kind: 'nested', obj: { a: { b: { c: '深度嵌套' } } }, arr: [{ x: 1 }, { x: 2 }], ok: false },
]

// Fixture 4 — one ILLEGAL literal LF inside the second record's string.
const rawLfBefore = '{"id":1,"kind":"before","ok":true}'
const rawLfBadPrefix = '{"id":2,"kind":"raw-lf","text":"第一行'
const rawLfBadSuffix = '第二行"}'
const rawLfAfter = '{"id":3,"kind":"after","ok":true}'
const rawLfBadRecord = rawLfBadPrefix + LF + rawLfBadSuffix
const rawLfInput = [rawLfBefore, rawLfBadRecord, rawLfAfter].join(LF) + LF

// Exact expected positions (byte offsets are independent of chunk size).
const rawLfOffset = byteLengthOf(rawLfBefore) + 1 + byteLengthOf(rawLfBadPrefix)
const rawLfColumn = byteLengthOf(rawLfBadPrefix) + 1
const rawLfEndLfOffset = rawLfOffset + 1 + byteLengthOf(rawLfBadSuffix)
const rawLfRecoveryAt = rawLfEndLfOffset + 1

export const FIXTURES: FixtureDef[] = [
  {
    id: 'plain',
    label: '普通文本',
    title: '三条普通 JSON 记录（中文 / emoji）',
    brief: '无字符串转义，验证常规 LF 帧边界与 UTF-8 字节切块。',
    input: plainInput,
    expect: { records: 3, failures: 0, values: plainValues },
  },
  {
    id: 'escapedQuote',
    label: '转义引号',
    title: '\\" 不提前关闭字符串；\\\\ 后接引号正确闭合',
    brief: '含转义引号、转义反斜杠、合法 \\n 转义；逐字段核验解码值。',
    input: escapedQuoteInput,
    expect: { records: 3, failures: 0, values: escapedQuoteValues },
  },
  {
    id: 'nested',
    label: '嵌套对象',
    title: '多层对象 / 数组中的转义字符串',
    brief: '嵌套结构不改变字符串状态机；嵌套字符串内的 \\n 与 \\" 合法。',
    input: nestedInput,
    expect: { records: 2, failures: 0, values: nestedValues },
  },
  {
    id: 'rawLf',
    label: '非法字面 LF',
    title: '字符串内真实 0x0A → 定位失败行并恢复',
    brief: '第二条记录字符串跨物理行含字面 LF；拒绝受损帧，下一记录在字节边界恢复。',
    input: rawLfInput,
    expect: {
      records: 2,
      failures: 1,
      failureKind: 'RAW_LF_IN_STRING',
      rawLf: { offset: rawLfOffset, line: 2, column: rawLfColumn },
      recovery: { at: rawLfRecoveryAt, line: 4, column: 1 },
      beforeRecord: { id: 1, kind: 'before', ok: true },
      afterRecord: { id: 3, kind: 'after', ok: true },
    },
  },
]

/** Default workbench sample: protocol-correct showcase (escaped \n and \"). */
export const sampleInput = [
  '{"type":"hello","text":"温度' + ESC_N + '🌡️","quote":"he said ' + ESC_Q + 'hi' + ESC_Q + '"}',
  '{"type":"metric","value":23.4,"unit":"C"}',
  '{"type":"close","ok":true,"nested":{"done":true}}',
].join(LF) + LF

// ---------------------------------------------------------------------------
// Byte-exact streaming state machine
// ---------------------------------------------------------------------------

const BYTE_LF = 0x0a
const BYTE_QUOTE = 0x22
const BYTE_BACKSLASH = 0x5c
const BYTE_LBRACE = 0x7b
const BYTE_RBRACE = 0x7d
const BYTE_LBRACKET = 0x5b
const BYTE_RBRACKET = 0x5d

function decodeFrame(bytes: Uint8Array, fatal: boolean): string {
  return new TextDecoder('utf-8', { fatal }).decode(bytes)
}

/** Map a UTF-16 JSON.parse error position to a global byte offset + byte L:C. */
function locateJsonError(
  message: string,
  text: string,
  frameBytes: Uint8Array,
  frameStart: number,
  frameLine: number,
): { offset: number; line: number; column: number } {
  const match = /position\s+(\d+)/i.exec(message)
  const utf16Pos = match ? Number(match[1]) : 0
  const byteInFrame = encoder.encode(text.slice(0, Math.max(0, Math.min(utf16Pos, text.length)))).length
  let line = frameLine
  let column = 1
  const limit = Math.min(byteInFrame, frameBytes.length)
  for (let i = 0; i < limit; i += 1) {
    if (frameBytes[i] === BYTE_LF) {
      line += 1
      column = 1
    } else {
      column += 1
    }
  }
  return { offset: frameStart + byteInFrame, line, column }
}

class JsonlFramer {
  readonly trace: TraceRow[] = []
  readonly records: ParsedRecord[] = []
  readonly failures: ParseFailure[] = []

  /** Global byte offset of the next byte to process (== consumed byte count). */
  offset = 0
  /** 1-based physical line / byte column at the current scan position. */
  line = 1
  column = 1

  private inString = false
  /** Previous ASCII byte was an unescaped backslash inside a string. */
  private escaped = false
  /** Bracket depth outside strings (trace observability only). */
  private depth = 0
  /** Set after a raw-LF violation: the damaged frame ends at the next LF. */
  private recovering = false

  private frameStart = 0
  private frameLine = 1
  private frameBytes: number[] = []
  private ordinal = 0
  private rawLfViolation: { offset: number; line: number; column: number } | null = null

  get frameByteCount(): number {
    return this.frameBytes.length
  }

  snapshotLabel(): string {
    if (this.recovering) return 'RECOVER · 等待下一 LF 对齐'
    if (this.inString) return this.escaped ? 'IN-STRING · ESCAPE' : 'IN-STRING'
    if (this.depth > 0) return `JSON depth ${this.depth}`
    return 'BOUNDARY · idle'
  }

  feed(chunk: Uint8Array): void {
    for (let i = 0; i < chunk.length; i += 1) this.step(chunk[i])
  }

  finish(): void {
    if (this.recovering && this.rawLfViolation) {
      // The damaged frame never reached its resynchronizing LF before EOF.
      const violation = this.rawLfViolation
      const text = decodeFrame(Uint8Array.from(this.frameBytes), false)
      let jsonMessage: string | undefined
      try {
        JSON.parse(text)
      } catch (caught) {
        jsonMessage = caught instanceof Error ? caught.message : String(caught)
      }
      this.failures.push({
        kind: 'RAW_LF_IN_STRING',
        message: `协议违规：字符串内字面 LF @ byte ${violation.offset}（L${violation.line}:C${violation.column}），且 EOF 前未遇到恢复边界；受损帧 byte ${this.frameStart}–${this.offset} 拒绝。`,
        byteOffset: violation.offset,
        line: violation.line,
        column: violation.column,
        frameStart: this.frameStart,
        frameEnd: this.offset,
        recoveryAt: null,
        recoveryLine: null,
        recoveryColumn: null,
        jsonMessage,
      })
      this.trace.push({
        offset: violation.offset,
        bytes: 1,
        kind: 'error',
        tone: 'error',
        line: violation.line,
        column: violation.column,
        state: 'ERROR · RAW LF IN STRING',
        output: `失败位置 byte ${violation.offset}（L${violation.line}:C${violation.column}）；EOF 前无恢复 LF。`,
      })
      this.trace.push({ offset: this.offset, bytes: 0, kind: 'end', tone: 'error', line: this.line, column: this.column, state: 'END · RECOVERY INCOMPLETE', output: `${this.records.length} records complete · ${this.failures.length} failures` })
      return
    }

    const tail = Uint8Array.from(this.frameBytes)
    const tailText = decodeFrame(tail, false)
    if (tailText.trim().length > 0) {
      this.failures.push({
        kind: 'TRUNCATED',
        message: `非空尾部记录缺少结束 LF：EOF @ byte ${this.offset}（L${this.line}:C${this.column}），该记录保持 incomplete，不进入 records。`,
        byteOffset: this.offset,
        line: this.line,
        column: this.column,
        frameStart: this.frameStart,
        frameEnd: this.offset,
        recoveryAt: null,
        recoveryLine: null,
        recoveryColumn: null,
      })
      this.trace.push({ offset: this.offset, bytes: 0, kind: 'error', tone: 'error', line: this.line, column: this.column, state: 'TRUNCATED · NO TERMINATOR', output: `尾部 ${tailText.length} 字符未以 LF 结束 @ byte ${this.offset}` })
      this.trace.push({ offset: this.offset, bytes: 0, kind: 'end', tone: 'error', state: 'END · TRUNCATED', output: `${this.records.length} records complete · 1 truncated tail` })
      return
    }

    this.trace.push({ offset: this.offset, bytes: 0, kind: 'end', tone: 'ok', line: this.line, column: this.column, state: 'END', output: `${this.records.length} records complete · ${this.failures.length} failures` })
  }

  private step(b: number): void {
    const atOffset = this.offset
    const atLine = this.line
    const atColumn = this.column
    this.frameBytes.push(b)

    if (b === BYTE_LF) {
      if (this.recovering) {
        // Deterministic resync: the next LF after the violation closes the
        // damaged frame at a complete byte boundary.
        this.completeDamagedFrame(atOffset, atLine, atColumn)
        this.advancePosition(b)
        return
      }
      if (this.inString) {
        // Illegal literal LF inside a JSON string: locate it, but do NOT treat
        // it as a record delimiter. Enter recovery for the damaged frame.
        if (!this.rawLfViolation) {
          this.rawLfViolation = { offset: atOffset, line: atLine, column: atColumn }
          this.trace.push({
            offset: atOffset,
            bytes: 1,
            kind: 'error',
            tone: 'error',
            line: atLine,
            column: atColumn,
            state: 'ERROR · RAW LF IN STRING',
            output: `字符串内出现字面 LF(0x0A)：协议禁止（字符串内换行须写作 \\n 两字符）。失败位置 byte ${atOffset}（L${atLine}:C${atColumn}）；该字节不结束记录，进入 RECOVER。`,
          })
        }
        this.recovering = true
        this.advancePosition(b)
        return
      }
      // Outside-string LF: the one and only record boundary.
      this.completeHealthyFrame(atOffset, atLine, atColumn)
      this.advancePosition(b)
      return
    }

    // Non-LF lexical update (skipped trust-wise while recovering; bytes are
    // still accumulated for the rejected frame).
    if (!this.recovering) {
      if (this.inString) {
        if (this.escaped) {
          // The byte after an unescaped backslash is an escaped character:
          // \" stays in-string, \\ clears the escape, \n is the two-char escape.
          this.escaped = false
        } else if (b === BYTE_BACKSLASH) {
          this.escaped = true
        } else if (b === BYTE_QUOTE) {
          this.inString = false
          this.escaped = false
        }
      } else if (b === BYTE_QUOTE) {
        this.inString = true
      } else if (b === BYTE_LBRACE || b === BYTE_LBRACKET) {
        this.depth += 1
      } else if (b === BYTE_RBRACE || b === BYTE_RBRACKET) {
        this.depth = Math.max(0, this.depth - 1)
      }
    }

    this.advancePosition(b)
  }

  private advancePosition(b: number): void {
    if (b === BYTE_LF) {
      this.line += 1
      this.column = 1
    } else {
      this.column += 1
    }
    this.offset += 1
  }

  private resetFrameAfterBoundary(lfOffset: number, lfLine: number): void {
    this.frameBytes = []
    this.rawLfViolation = null
    this.inString = false
    this.escaped = false
    this.depth = 0
    this.recovering = false
    this.frameStart = lfOffset + 1
    this.frameLine = lfLine + 1
  }

  private completeHealthyFrame(lfOffset: number, lfLine: number, lfColumn: number): void {
    // frameBytes ends with the terminating LF; frame content excludes it.
    const span = this.frameBytes.length
    const contentBytes = Uint8Array.from(this.frameBytes.slice(0, -1))
    const start = this.frameStart
    const startLine = this.frameLine

    let text: string
    try {
      text = decodeFrame(contentBytes, true)
    } catch {
      this.failures.push({
        kind: 'BAD_UTF8',
        message: `帧内存在非法 UTF-8 字节序列 @ byte ${start}（L${startLine}:C1），无法解码。`,
        byteOffset: start,
        line: startLine,
        column: 1,
        frameStart: start,
        frameEnd: lfOffset,
        recoveryAt: lfOffset + 1,
        recoveryLine: lfLine + 1,
        recoveryColumn: 1,
      })
      this.trace.push({ offset: start, bytes: span, kind: 'error', tone: 'error', line: startLine, column: 1, state: 'ERROR · BAD UTF-8', output: `帧 byte ${start}–${lfOffset} UTF-8 致命解码失败，丢弃并恢复。` })
      this.pushRecoveryRow(lfOffset, lfLine)
      this.resetFrameAfterBoundary(lfOffset, lfLine)
      return
    }

    if (!text.trim()) {
      this.trace.push({ offset: lfOffset, bytes: span, kind: 'frame', tone: 'muted', line: lfLine, column: lfColumn, state: 'BLANK · skipped', output: `空白帧 @ byte ${lfOffset}（L${lfLine}:C${lfColumn}），按 JSON Lines 惯例跳过。` })
      this.resetFrameAfterBoundary(lfOffset, lfLine)
      return
    }

    this.ordinal += 1
    try {
      const record = JSON.parse(text) as ParsedRecord
      this.records.push(record)
      const preview = JSON.stringify(record)
      this.trace.push({
        offset: start,
        bytes: span,
        kind: 'frame',
        tone: 'ok',
        line: startLine,
        column: 1,
        state: `RECORD #${this.ordinal} OK`,
        output: `${preview.length > 72 ? `${preview.slice(0, 72)}…` : preview} ｜ 终止 LF @ byte ${lfOffset}（L${lfLine}:C${lfColumn}）`,
      })
    } catch (caught) {
      const jsonMessage = caught instanceof Error ? caught.message : String(caught)
      const location = locateJsonError(jsonMessage, text, contentBytes, start, startLine)
      this.failures.push({
        kind: 'JSON_PARSE',
        message: `JSON 解析失败 @ byte ${location.offset}（L${location.line}:C${location.column}）：${jsonMessage}`,
        byteOffset: location.offset,
        line: location.line,
        column: location.column,
        frameStart: start,
        frameEnd: lfOffset,
        recoveryAt: lfOffset + 1,
        recoveryLine: lfLine + 1,
        recoveryColumn: 1,
        jsonMessage,
      })
      this.trace.push({ offset: lfOffset, bytes: span, kind: 'error', tone: 'error', line: lfLine, column: lfColumn, state: 'FRAME REJECTED · JSON', output: `帧 byte ${start}–${lfOffset} JSON 解析失败（根因 @ byte ${location.offset} L${location.line}:C${location.column}）；在 LF 边界丢弃。` })
      this.pushRecoveryRow(lfOffset, lfLine)
    }

    this.resetFrameAfterBoundary(lfOffset, lfLine)
  }

  private completeDamagedFrame(lfOffset: number, lfLine: number, lfColumn: number): void {
    const span = this.frameBytes.length
    const contentBytes = Uint8Array.from(this.frameBytes.slice(0, -1))
    const violation = this.rawLfViolation as { offset: number; line: number; column: number }
    const text = decodeFrame(contentBytes, false)

    let jsonMessage: string | undefined
    try {
      JSON.parse(text)
    } catch (caught) {
      jsonMessage = caught instanceof Error ? caught.message : String(caught)
    }

    this.failures.push({
      kind: 'RAW_LF_IN_STRING',
      message: `协议违规：JSON 字符串内出现字面 LF @ byte ${violation.offset}（L${violation.line}:C${violation.column}）；字符串内换行必须写作转义序列 \\n（0x5C 0x6E），嵌套对象同样禁止字面 LF。受损帧 byte ${this.frameStart}–${lfOffset} 已拒绝。`,
      byteOffset: violation.offset,
      line: violation.line,
      column: violation.column,
      frameStart: this.frameStart,
      frameEnd: lfOffset,
      recoveryAt: lfOffset + 1,
      recoveryLine: lfLine + 1,
      recoveryColumn: 1,
      jsonMessage,
    })

    this.trace.push({
      offset: lfOffset,
      bytes: span,
      kind: 'error',
      tone: 'error',
      line: lfLine,
      column: lfColumn,
      state: 'FRAME REJECTED · RAW LF',
      output: `受损帧在下一个 LF 边界 byte ${lfOffset}（L${lfLine}:C${lfColumn}）结束并丢弃；失败状态位置保留为 byte ${violation.offset}（L${violation.line}:C${violation.column}）。`,
    })
    this.pushRecoveryRow(lfOffset, lfLine)
    this.resetFrameAfterBoundary(lfOffset, lfLine)
  }

  private pushRecoveryRow(lfOffset: number, lfLine: number): void {
    this.trace.push({
      offset: lfOffset + 1,
      bytes: 0,
      kind: 'recovery',
      tone: 'recovery',
      line: lfLine + 1,
      column: 1,
      state: 'RECOVERY · RESYNC',
      output: `已在完整字节边界 byte ${lfOffset + 1}（L${lfLine + 1}:C1）重新对齐；下一行按正常字符串状态机继续解析。`,
    })
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function canonicalSignature(records: ParsedRecord[], failures: ParseFailure[]): string {
  return JSON.stringify({
    records,
    failures: failures.map((failure) => [
      failure.kind,
      failure.byteOffset,
      failure.line,
      failure.column,
      failure.frameStart,
      failure.frameEnd,
      failure.recoveryAt,
      failure.recoveryLine,
      failure.recoveryColumn,
    ]),
  })
}

/**
 * Parse the input as JSON Lines while feeding it in fixed-size byte chunks,
 * exactly as a streaming receiver would. All framing state persists across
 * chunks; the result is independent of chunkSize.
 */
export function parseChunks(input: string, chunkSize: number): ParseResult {
  const size = Number.isFinite(chunkSize) && chunkSize > 0 ? Math.floor(chunkSize) : 1
  const bytes = encoder.encode(input)
  const framer = new JsonlFramer()

  for (let offset = 0; offset < bytes.length; offset += size) {
    const slice = bytes.slice(offset, Math.min(bytes.length, offset + size))
    const chunkRow: TraceRow = {
      offset,
      bytes: slice.length,
      kind: 'chunk',
      tone: 'muted',
      state: 'FEED CHUNK',
      output: `送入字节 [${offset}–${offset + slice.length})，${slice.length} B`,
    }
    framer.trace.push(chunkRow)
    framer.feed(slice)
    chunkRow.state = framer.snapshotLabel()
    chunkRow.line = framer.line
    chunkRow.column = framer.column
    chunkRow.output = `切块 [${offset}–${offset + slice.length}) ${slice.length} B → 扫描位置 byte ${framer.offset}（L${framer.line}:C${framer.column}）；当前帧缓冲 ${framer.frameByteCount} B`
  }

  framer.finish()

  const failures = framer.failures
  return {
    records: framer.records,
    trace: framer.trace,
    error: failures.length > 0 ? failures[0].message : null,
    failures,
    decoded: input,
    byteLength: bytes.length,
    canonical: canonicalSignature(framer.records, failures),
  }
}

/** Chunk-size invariance signature used by the property panel. */
export function partitionSignature(input: string, sizes: number[]): string {
  return sizes.map((size) => parseChunks(input, size).canonical).join('|')
}

// ---------------------------------------------------------------------------
// Four-fixture verification suite (used by the UI panel and the Node script)
// ---------------------------------------------------------------------------

export type CheckLine = { label: string; ok: boolean }

export type FixtureRun = { size: number; records: number; failures: number; canonical: string }

export type FixtureReport = {
  def: FixtureDef
  runs: FixtureRun[]
  invariant: boolean
  primary: ParseResult
  checks: CheckLine[]
  pass: boolean
}

export const VERIFY_SIZES = [1, 2, 3, 4, 5, 7, 8, 13, 16, 32, 64]

export function verifyFixtures(sizes: number[] = VERIFY_SIZES): FixtureReport[] {
  return FIXTURES.map((def) => {
    const runs: FixtureRun[] = sizes.map((size) => {
      const result = parseChunks(def.input, size)
      return { size, records: result.records.length, failures: result.failures.length, canonical: result.canonical }
    })
    const invariant = runs.every((run) => run.canonical === runs[0].canonical)
    const primary = parseChunks(def.input, 1)
    const expectation = def.expect
    const checks: CheckLine[] = []

    checks.push({ label: `完整记录数 ${primary.records.length}/${expectation.records}`, ok: primary.records.length === expectation.records })
    checks.push({ label: `失败帧数量 ${primary.failures.length}/${expectation.failures}`, ok: primary.failures.length === expectation.failures })

    if (expectation.values) {
      checks.push({
        label: '记录内容与期望 JSON 逐字段一致',
        ok: JSON.stringify(primary.records) === JSON.stringify(expectation.values),
      })
    }

    const firstFailure = primary.failures[0]
    if (expectation.failureKind) {
      checks.push({ label: `失败类型为 ${expectation.failureKind}`, ok: firstFailure?.kind === expectation.failureKind })

      if (expectation.rawLf && firstFailure) {
        const expected = expectation.rawLf
        checks.push({
          label: `失败位置 byte ${firstFailure.byteOffset} · L${firstFailure.line}:C${firstFailure.column}（期望 byte ${expected.offset} · L${expected.line}:C${expected.column}）`,
          ok:
            firstFailure.byteOffset === expected.offset &&
            firstFailure.line === expected.line &&
            firstFailure.column === expected.column,
        })
      }

      if (expectation.recovery && firstFailure) {
        const expected = expectation.recovery
        checks.push({
          label: `恢复状态位置 byte ${firstFailure.recoveryAt} · L${firstFailure.recoveryLine}:C${firstFailure.recoveryColumn}（期望 byte ${expected.at} · L${expected.line}:C${expected.column}）`,
          ok:
            firstFailure.recoveryAt === expected.at &&
            firstFailure.recoveryLine === expected.line &&
            firstFailure.recoveryColumn === expected.column,
        })
      }

      if (expectation.beforeRecord) {
        checks.push({
          label: '错误前记录已正常解析',
          ok: JSON.stringify(primary.records[0]) === JSON.stringify(expectation.beforeRecord),
        })
      }
      if (expectation.afterRecord) {
        checks.push({
          label: '错误后下一条记录在字节边界恢复并完整解析',
          ok: JSON.stringify(primary.records[primary.records.length - 1]) === JSON.stringify(expectation.afterRecord),
        })
      }

      const errorTraceAt = expectation.rawLf
        ? primary.trace.some((row) => row.kind === 'error' && row.offset === expectation.rawLf?.offset && row.state.includes('RAW LF'))
        : false
      const recoveryTraceAt = expectation.recovery
        ? primary.trace.some((row) => row.kind === 'recovery' && row.offset === expectation.recovery?.at)
        : false
      checks.push({ label: '轨迹同时包含错误行定位与 RECOVERY 恢复行', ok: errorTraceAt && recoveryTraceAt })
    }

    checks.push({
      label: `全部 ${sizes.length} 种切块大小（${sizes.join(', ')}）记录与失败位置签名一致`,
      ok: invariant,
    })

    return { def, runs, invariant, primary, checks, pass: checks.every((check) => check.ok) }
  })
}

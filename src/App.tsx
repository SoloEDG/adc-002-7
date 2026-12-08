import { useMemo, useState } from 'react'
import { Braces, Bug, Check, CircleAlert, FileCode2, FlaskConical, ListTree, Play, RotateCcw, Scissors, Terminal, ShieldCheck, Crosshair } from 'lucide-react'
import { parseChunks, partitionSignature, sampleInput, FIXTURES, verifyFixtures } from './domain'

const tabs = [
  { id: 'grammar', label: '协议语法', icon: Braces },
  { id: 'chunks', label: '输入切片', icon: Scissors },
  { id: 'trace', label: '状态机轨迹', icon: ListTree },
  { id: 'recovery', label: '错误恢复', icon: Bug },
  { id: 'verify', label: '四项核验', icon: ShieldCheck },
  { id: 'properties', label: '属性测试', icon: FlaskConical },
]

const fixtureButtons = FIXTURES.map((fixture) => ({ id: fixture.id, label: fixture.label }))

export function App() {
  const [active, setActive] = useState('chunks')
  const [input, setInput] = useState(sampleInput)
  const [chunkSize, setChunkSize] = useState(5)
  const [tested, setTested] = useState(true)
  const [activeFixture, setActiveFixture] = useState<string>('sample')
  const result = useMemo(() => parseChunks(input, chunkSize), [input, chunkSize])
  const byteLength = new TextEncoder().encode(input).length
  const properties = [1, 2, 3, 5, 8, 13].map((size) => ({ size, output: partitionSignature(input, [size]), result: parseChunks(input, size) }))
  const same = properties.every((property) => property.output === properties[0].output)
  const suite = useMemo(() => verifyFixtures(), [])
  const suitePass = suite.every((report) => report.pass)

  function loadTruncated() {
    setInput('{"type":"hello","text":"跨块 UTF-8 🌡️"}\n{"type":"metric","value":23.4}')
    setActiveFixture('truncated')
    setTested(true)
  }

  function loadFixture(id: string) {
    const fixture = FIXTURES.find((item) => item.id === id)
    if (!fixture) return
    setInput(fixture.input)
    setActiveFixture(id)
    setTested(true)
  }

  function resetSample() {
    setInput(sampleInput)
    setActiveFixture('sample')
    setTested(true)
  }

  const badge = result.failures.length === 0
    ? { text: 'VALID', cls: '' }
    : result.failures.some((failure) => failure.kind === 'TRUNCATED') && result.failures.every((failure) => failure.kind === 'TRUNCATED')
      ? { text: 'TRUNCATED', cls: 'error' }
      : { text: 'ERROR', cls: 'error' }

  return <main className="console-shell">
    <header className="console-top"><div className="console-brand"><span className="brand-glyph"><Terminal size={18} /></span><div><b>Chunk Protocol Workbench</b><small>STREAM PARSER / SESSION 8F2A</small></div></div><div className="top-right"><span className="build-state"><i />local fixture</span><span className="top-sep" /> UTF-8 · JSONL <button className="icon-btn" aria-label="重置样例" onClick={resetSample}><RotateCcw size={15} /></button></div></header>
    <div className="console-layout">
      <aside className="console-sidebar"><div className="side-label">PARSER PIPELINE</div><nav>{tabs.map(({ id, label, icon: Icon }) => <button key={id} onClick={() => { setActive(id); document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' }) }} className={active === id ? 'side-item active' : 'side-item'}><Icon size={16} /><span>{label}</span>{id === 'properties' && same && <Check size={14} className="side-ok" />}{id === 'verify' && suitePass && <Check size={14} className="side-ok" />}</button>)}</nav><div className="side-info"><span>PROTOCOL</span><b>NDJSON / v2</b><small>LF 仅在字符串外结束记录</small><div className="side-divider"/><span>BOUNDS</span><b>chunk size 1–64 bytes</b><small>input ≤ 8 KB / trace retained</small></div></aside>
      <section className="console-main"><div className="console-title"><div><div className="kicker">WORKSPACE / {active.toUpperCase()}</div><h1>转义分隔符感知的 JSON Lines 解析器</h1><p>字符串内换行必须写作两个字符 \n；转义引号不得关闭字符串；非法字面 LF 精确定位并在字节边界恢复。</p></div><button className="run-button" onClick={() => setTested(true)}><Play size={14} fill="currentColor"/>解析输入</button></div>
        <div className="editor-grid"><section id="chunks" className="console-panel input-panel"><div className="panel-bar"><span><FileCode2 size={15}/>输入字节流</span><span>{byteLength} bytes</span></div><textarea aria-label="输入协议数据" value={input} onChange={(event) => { setInput(event.target.value); setActiveFixture('custom'); setTested(false) }} spellCheck={false}/><div className="fixture-bar"><span className="fixture-bar-label"><Crosshair size={12}/>四种核验输入</span>{fixtureButtons.map((fixture) => <button key={fixture.id} className={`fixture-btn ${activeFixture === fixture.id ? 'active' : ''} ${fixture.id === 'rawLf' ? 'danger' : ''}`} onClick={() => loadFixture(fixture.id)}>{fixture.label}</button>)}<button className="fixture-btn" onClick={loadTruncated}>截断样例</button></div><div className="editor-controls"><label>每块字节数 <input type="range" min="1" max="16" value={chunkSize} onChange={(event) => setChunkSize(Number(event.target.value))}/><b>{chunkSize} B</b></label><span className="control-hint">按完整字节边界切块，状态跨块保持</span></div><div className="byte-ruler">{Array.from({ length: Math.min(24, byteLength) }, (_, index) => <span key={index} className={index % chunkSize === 0 ? 'chunk-start' : ''}>{index.toString(16).padStart(2, '0')}</span>)}</div></section>
          <section id="recovery" className="console-panel output-panel"><div className="panel-bar"><span><Braces size={15}/>解析结果</span><span className={`parse-badge ${badge.cls}`}>{badge.text}</span></div><div className="result-count"><strong>{result.records.length.toString().padStart(2, '0')}</strong><span>complete records</span><b className={result.failures.length ? 'has-error' : ''}>{result.failures.length ? <CircleAlert size={15}/> : <Check size={15}/>}</b></div><pre>{result.records.length ? JSON.stringify(result.records, null, 2) : <span className="placeholder">等待完整记录</span>}</pre><div className="failure-list">{result.failures.map((failure) => <FailureCard key={`${failure.kind}-${failure.byteOffset}`} failure={failure} />)}</div></section></div>
        <section id="trace" className="console-panel trace-panel"><div className="panel-bar"><span><ListTree size={15}/>状态机轨迹</span><span>BYTE SCAN → STRING ESCAPE → FRAME BOUNDARY → RECOVERY</span></div><div className="trace-head"><span>OFFSET</span><span>位置 L:C</span><span>LEN</span><span>STATE</span><span>DETAIL</span></div><div className="trace-body">{!tested ? <div className="trace-hint">输入已修改 — 点击右上角「解析输入」生成状态机轨迹（轨迹随切块大小变化，记录与失败位置保持不变）。</div> : result.trace.map((row, index) => <div className={`trace-row row-${row.kind ?? 'chunk'} tone-${row.tone ?? 'muted'}`} key={`${row.offset}-${index}`}><span>{row.offset.toString().padStart(4, '0')}</span><span className="pos-cell">{row.line !== undefined ? <><b>L{row.line}</b>:C{row.column ?? 1}</> : '—'}</span><span>{row.bytes}</span><span className={row.tone === 'error' ? 'state-warn' : row.tone === 'ok' ? 'state-ok' : row.tone === 'recovery' ? 'state-rec' : 'state-muted'}>{row.state}</span><span title={row.output}>{row.output}</span></div>)}</div><div className="trace-legend"><span><i className="legend-dot dot-chunk"/>切块</span><span><i className="legend-dot dot-frame"/>完整记录</span><span><i className="legend-dot dot-error"/>失败位置</span><span><i className="legend-dot dot-recovery"/>恢复对齐</span></div></section>
        <section id="verify" className="console-panel verify-panel"><div className="panel-bar"><span><ShieldCheck size={15}/>四项输入核验</span><span className={suitePass ? 'suite-pass' : 'suite-fail'}>{suitePass ? '4 / 4 SUITES PASS · 11 CHUNK SIZES' : 'SUITE FAILURE'}</span></div><p className="verify-intro">普通文本、转义引号、嵌套对象、非法字面 LF 四类输入分别按 1–64 共 11 种切块运行；比较记录序列与失败字节位置，并核验错误后下一记录在完整字节边界恢复。</p><div className="verify-grid">{suite.map((report) => <VerifyCard key={report.def.id} report={report} active={activeFixture === report.def.id} onLoad={() => loadFixture(report.def.id)} />)}</div></section>
        <div className="lower-grid"><section id="properties" className="console-panel property-panel"><div className="panel-bar"><span><FlaskConical size={15}/>切分不变性</span><span>{same ? 'ALL PARTITIONS AGREE' : 'DIVERGENCE'}</span></div><p>同一字节流按不同边界送入，最终记录序列与失败位置逐项比较。</p><div className="property-list">{properties.map((property) => <div key={property.size}><span>{property.size} B chunks</span><i style={{ width: `${Math.min(100, property.result.trace.length * 7)}%` }}/><b className={property.result.failures.length ? 'bad' : 'good'}>{property.result.failures.length ? `${property.result.records.length} rec · ${property.result.failures.length} fail` : property.result.records.length + ' records'}</b></div>)}</div></section><section id="grammar" className="console-panel grammar-panel"><div className="panel-bar"><span><Braces size={15}/>帧约定</span><span>JSON LINES v2</span></div><div className="grammar-row"><code>frame</code><span>只有字符串外的 LF（0x0A）字节结束一条记录</span></div><div className="grammar-row"><code>escape</code><span>字符串内换行必须是两个字符 \ + n；\" 为转义引号，不提前关闭字符串</span></div><div className="grammar-row"><code>nested</code><span>嵌套对象 / 数组内的字符串遵循同一转义状态机，字面 LF 同样非法</span></div><div className="grammar-row"><code>recovery</code><span>非法 LF 定位到 byte / L:C，受损帧在下一个 LF 边界丢弃并重新对齐</span></div><div className="grammar-row"><code>eof</code><span>非空尾部缺少结束 LF 时保留为 TRUNCATED，不视为完整记录</span></div><div className="grammar-note">属性结论只对当前有限样例与列出的切分大小成立；核验脚本见 scripts/verify-protocol.ts。</div></section></div>
        <footer className="console-footer"><span>{active === 'grammar' ? '协议语法视图' : active === 'recovery' ? '错误恢复视图' : active === 'verify' ? '四项核验视图' : '解析器状态已本地计算'}</span><span>{same ? 'partition invariance: pass' : 'partition invariance: fail'} · suite {suitePass ? 'pass' : 'fail'} · {byteLength} bytes</span></footer>
      </section>
    </div>
  </main>
}

function FailureCard({ failure }: { failure: import('./domain').ParseFailure }) {
  return <div className={`parse-error failure-card kind-${failure.kind}`}><CircleAlert size={15}/><div className="failure-body"><b>{failure.kind}</b><span>{failure.message}</span><div className="pos-chips"><span className="pos-chip primary"><Crosshair size={11}/>失败位置 byte {failure.byteOffset} · L{failure.line}:C{failure.column}</span>{failure.recoveryAt !== null && <span className="pos-chip recovery"><Check size={11}/>恢复对齐 byte {failure.recoveryAt} · L{failure.recoveryLine}:C{failure.recoveryColumn}</span>}{failure.jsonMessage && <span className="pos-chip json">{failure.jsonMessage}</span>}</div></div></div>
}

function VerifyCard({ report, active, onLoad }: { report: import('./domain').FixtureReport; active: boolean; onLoad: () => void }) {
  const { def, pass, checks, invariant, primary } = report
  return <article className={`verify-card ${pass ? 'pass' : 'fail'} ${active ? 'selected' : ''}`}>
    <div className="verify-card-head"><div><b>{def.label}</b><small>{def.title}</small></div><span className={`verify-badge ${pass ? 'ok' : 'bad'}`}>{pass ? <><Check size={12}/>PASS</> : <><CircleAlert size={12}/>FAIL</>}</span></div>
    <pre className="verify-preview">{def.input.replaceAll('\n', '⏎\n')}</pre>
    <ul className="check-list">{checks.map((check, index) => <li key={index} className={check.ok ? 'check-ok' : 'check-bad'}>{check.ok ? <Check size={11}/> : <CircleAlert size={11}/>}<span>{check.label}</span></li>)}</ul>
    <div className="verify-card-foot"><span>{invariant ? `切块不变性 ✓ ${report.runs.length} sizes` : '切块不一致 ✗'}</span><button onClick={onLoad}>{active ? '当前载入' : '载入此输入'}</button></div>
    {primary.failures[0] && <div className="verify-position"><Crosshair size={12}/><span>失败状态：byte {primary.failures[0].byteOffset} · L{primary.failures[0].line}:C{primary.failures[0].column}（{primary.failures[0].kind}）{primary.failures[0].recoveryAt !== null ? ` → 恢复 byte ${primary.failures[0].recoveryAt}` : ''}</span></div>}
  </article>
}

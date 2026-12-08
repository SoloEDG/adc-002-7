// Render the real <App/> to string via Vite's SSR module loader and assert that
// the four-fixture suite, positions and recovery annotations are present.
// Run: node scripts/smoke-ssr.mjs
//
// Note: renderToString entity-escapes text content (&quot; etc.); probes are
// matched against the escaped markup where they include quotes.

import { createServer } from 'vite'
import React from 'react'
import { renderToString } from 'react-dom/server'

const server = await createServer({
  root: process.cwd(),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'silent',
})

let failed = 0
try {
  const { App } = await server.ssrLoadModule('/src/App.tsx')
  const html = renderToString(React.createElement(App))
  const probes = [
    '转义分隔符感知的 JSON Lines 解析器',
    '四种核验输入',
    '普通文本',
    '转义引号',
    '嵌套对象',
    '非法字面 LF',
    '4 / 4 SUITES PASS',
    '失败位置 byte 76 · L2:C42',
    '恢复状态位置 byte 89 · L4:C1',
    '轨迹同时包含错误行定位与 RECOVERY 恢复行',
    '状态机轨迹',
    '切分不变性',
    '只有字符串外的 LF（0x0A）字节结束一条记录',
    // Default sample renders 3 protocol-valid records (pretty JSON, escaped quotes).
    'type&quot;: &quot;hello&quot;',
  ]
  for (const probe of probes) {
    const found = html.includes(probe)
    console.log(`${found ? 'PASS' : 'FAIL'}  render contains: ${probe}`)
    if (!found) failed += 1
  }
  console.log(`\nSSR HTML length: ${html.length} chars`)
} catch (error) {
  failed += 1
  console.error('SSR render threw:', error)
} finally {
  await server.close()
}

process.exit(failed === 0 ? 0 : 1)

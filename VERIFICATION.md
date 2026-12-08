# ADC-002 · 转义分隔符支持 — 核验报告

日期：2026-12-08 · 对应需求：JSON 字符串中的转义分隔符 / 非法字面 LF 定位与恢复

## 1. 协议规则（实现口径）

- JSON Lines 记录**只在字符串外的 LF 字节（`0x0A`）**结束。
- 字符串内的换行必须写成两个协议字符 `\` + `n`（字节 `0x5C 0x6E`）；嵌套对象 / 数组中的字符串同理，均不得包含字面 LF。
- 转义引号 `\"`（`0x5C 0x22`）不得提前关闭字符串；`\\`（两个反斜杠）表示转义反斜杠，其后的 `"` 是真正的字符串闭合引号。
- 扫描在**字节层**进行并跨切块保持状态（UTF-8 续字节均 ≥ `0x80`，不可能与 `0x0A/0x22/0x5C` 冲突）；完整帧再用 fatal UTF-8 解码器与 `JSON.parse` 校验。
- 发现字符串内字面 LF 时：在该字节记录失败状态位置（`byte / L行:C列`），该 LF **不作为记录分隔符**；受损帧在下一个 LF 边界被拒绝并丢弃，恢复行标注重新对齐的完整字节边界，随后的记录按正常状态机继续解析。

核心实现：`src/domain.ts` 中的 `JsonlFramer`（状态：`BOUNDARY / JSON depth / IN-STRING / IN-STRING·ESCAPE / RECOVER`），公开 API 保持 `parseChunks(input, chunkSize)` 签名并扩展 `failures`、`trace[].line/column/kind/tone`、`canonical`。

## 2. 四种核验输入与结果

核验脚本：`scripts/verify-protocol.ts`（`npm run verify`）；UI 套件：工作台「四项核验」页签（`verifyFixtures()`，11 种切块大小）；React 渲染冒烟：`node scripts/smoke-ssr.mjs`。

| # | 输入 | 覆盖点 | 期望 | 实际 |
|---|------|--------|------|------|
| 1 | `plain` 普通文本 | 3 条普通记录、中文、emoji、常规 LF 边界 | 3 records / 0 failures，内容 deep-equal | ✅ PASS |
| 2 | `escapedQuote` 转义引号 | `\"` 不提前闭串；`\\` 后接 `"` 正确闭合；合法 `\n` 转义；多键值 | 3 records / 0 failures，解码值逐字段一致 | ✅ PASS |
| 3 | `nested` 嵌套对象 | 多层 `{}`/`[]` 内字符串的 `\n`、`\"`；深度计数 | 2 records / 0 failures，结构 deep-equal | ✅ PASS |
| 4 | `rawLf` 非法字面 LF | 第二条记录字符串跨物理行含真实 `0x0A`；错误后下一记录恢复 | 2 records（before + after）/ 1 failure `RAW_LF_IN_STRING` | ✅ PASS |

所有四种输入在切块大小 **1..64 全部 64 种**下，记录序列与失败位置的规范签名完全一致（脚本另跑 11 种声明尺寸的 UI 套件）。

附加微用例（全部通过）：合法 `\n` 转义解码为值内换行；`\"` 在 chunkSize=3 错位切块下正确；`\\"`（转义反斜杠+闭合引号）；微缩非法 LF 后下一记录恢复；`JSON.parse` 语法错误帧恢复；无尾 LF 的截断尾部报 `TRUNCATED` 且前序记录保留。

## 3. 失败状态位置与恢复轨迹（非法字面 LF，便于复查）

`rawLf` 输入共 123 字节，4 个 LF 偏移 `[34, 76, 88, 122]`，物理行字节跨度：

```
L1  bytes [0,34)    {"id":1,"kind":"before","ok":true}
L2  bytes [35,76)   {"id":2,"kind":"raw-lf","text":"第一行      <- 非法 LF 在 byte 76（L2:C42）
L3  bytes [77,88)   第二行"}                                          <- 受损帧结束 LF 在 byte 88（L3:C12）
L4  bytes [89,122)  {"id":3,"kind":"after","ok":true}               <- 恢复起点 byte 89（L4:C1）
```

chunkSize=1 的事件轨迹（与 UI「状态机轨迹」一致，切块行省略）：

```
00000  L01:C001  [frame]    RECORD #1 OK        {"id":1,"kind":"before","ok":true} ｜ 终止 LF @ byte 34（L1:C35）
00076  L02:C042  [error]    ERROR · RAW LF IN STRING
       字符串内出现字面 LF(0x0A)：协议禁止（字符串内换行须写作 \n 两字符）。
       失败位置 byte 76（L2:C42）；该字节不结束记录，进入 RECOVER。
00088  L03:C012  [error]    FRAME REJECTED · RAW LF
       受损帧在下一个 LF 边界 byte 88（L3:C12）结束并丢弃；失败状态位置保留为 byte 76（L2:C42）。
00089  L04:C001  [recovery] RECOVERY · RESYNC
       已在完整字节边界 byte 89（L4:C1）重新对齐；下一行按正常字符串状态机继续解析。
00089  L04:C001  [frame]    RECORD #2 OK        {"id":3,"kind":"after","ok":true} ｜ 终止 LF @ byte 122（L4:C34）
00123  L05:C001  [end]      END                 2 records complete · 1 failures
```

UI 中的对应标注：

- 「解析结果」面板的红色失败卡片：`失败位置 byte 76 · L2:C42` 与绿色芯片 `恢复对齐 byte 89 · L4:C1`（含 `RAW_LF_IN_STRING` 与 JSON 错误详情）。
- 「四项核验」卡片底部：`失败状态：byte 76 · L2:C42（RAW_LF_IN_STRING） → 恢复 byte 89`。
- 「状态机轨迹」面板：错误行红色高亮（`row-error`）、恢复行绿色高亮（`row-recovery`），每行带 `OFFSET` 与 `位置 L:C` 两列。

以上位置在任意切块大小（含逐字节 chunkSize=1）下恒定，因为位置是全局字节偏移，状态机跨块保持。

## 4. 复查命令

```bash
npm ci                 # 安装依赖（已验证）
npm run typecheck      # tsc --noEmit，strict 通过
npm run build          # vite build 通过（dist 产物）
npm run verify         # 四类输入 + 1..64 切块不变性 + 位置断言，退出码 0
node scripts/smoke-ssr.mjs   # 真实 <App/> SSR 渲染冒烟，14 项探针全部命中
npm run dev            # 本地工作台；点「四项核验输入」按钮载入四类输入
```

最近一次 `npm run verify` 输出结尾：

```
ALL VERIFICATION CHECKS PASSED
 - 4 required fixtures × 11 chunk sizes in suite
 - exhaustive chunk sizes 1..64 invariance for all fixtures
 - exact failure positions and recovery boundaries asserted
 - escape state-machine micro-cases + error recovery cases passed
```

## 5. 改动文件

- `src/domain.ts`：重写为字节级转义感知帧状态机；新增 `ParseFailure`、带位置的 `TraceRow`、`FIXTURES`、`verifyFixtures()`、`canonical`；默认样例改为协议合法的转义写法（运行时字符串中 `\n` 为两字符）。
- `src/App.tsx`：新增「四项核验」页签与卡片、四个核验输入按钮、失败位置/恢复芯片、五列轨迹（OFFSET / 位置 L:C / LEN / STATE / DETAIL）与图例、更新帧约定文案。
- `src/style.css`：核验卡片、失败芯片、轨迹行 tone/kind 样式与五列网格（含窄屏）。
- `scripts/verify-protocol.ts`：可重复的协议核验脚本（断言 + 轨迹转储）。
- `scripts/smoke-ssr.mjs`：App SSR 渲染冒烟。
- `package.json`：新增 `npm run verify`。

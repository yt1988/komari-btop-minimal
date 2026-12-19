# Btop Minimal for Komari

一个面向个人探针的极简 Komari 主题，以经典命令行监控工具 btop 为视觉参考。

![Btop Minimal theme preview](./preview.png)

## 特性

- 自适应节点列表：桌面端保持紧凑单行，窄屏自动拆行为节点名、资源、网络和流量。
- 按 Komari 后台 `weight` 保持节点排序，并支持分组筛选。
- 有流量限额的节点显示简洁进度条；使用量超过 80% 以黄色提示。
- 节点详情页合并实时指标与延迟图表，支持 `1h`、`6h`、`24h`、`3d`、`7d`、`30d`。
- 延迟图表为每个监测目标保留稳定的专属颜色，并支持多目标叠加筛选。
- 仅使用主题自身资源，无外部图标或运行时依赖。

## 操作

- 点按标题里的 `nodes` 或按 `/`，按节点名、分组或地区搜索。用 ↑ ↓ 选择，Enter 打开匹配节点。空搜索失焦或按 Enter 时收起。有关键词时按 Esc 或点 × 清除并退出。点按页首的 `[?]` 或按 `?` 查看快捷键。
- 详情页用 J / K 切换节点，1–4 切换 CPU、内存、网络、延迟，← → 切换时间范围。点按曲线锁定时间，再点或按 Esc 解锁。锁定时间超出新窗口时自动解除。
- AVG 按样本数加权。MAX 为返回点中的最大值，MAX 3m AVG 表示最高的三分钟均值。灰色区域代表记录缺口，红色表示当前离线。
- 首页点按异常计数筛选。标题计数覆盖首页全部节点或详情页当前节点。CPU 或内存达到 90% 持续一分钟、磁盘达到 90%、流量超过 80% 会提示，流量达到 95% 标红。高吞吐只强调显示。
- ◐ 表示连续取得快照但节点上报时间停滞，阈值取 30 秒和估算上报间隔三倍中的较大值。整页断连单独提示，原数值保留。

## 安装

从 GitHub Releases 下载最新的 `komari-btop-minimal.zip`，在 Komari 管理后台导入主题包。

## 开发

需要 Node.js `22.12.0` 和 npm 10（参见 `.nvmrc` 与 `package.json`）。

```bash
npm ci
npm run dev
npm run check
npm run package
```

`dev` 和 `build` 会自动从 `flag-icons` 生成本地国旗资源；运行时不会请求外部图标服务。`package` 会先执行类型检查和测试，然后生成 `release/komari-btop-minimal.zip`。

反向代理可将主题挂在 `/monitor/` 等子路径下。代理需将该前缀下的页面、静态资源和 API 一并去掉前缀转发到 Komari，并为 `/monitor/api/clients` 开启 WebSocket 转发。请避开以 `/nodes` 或 `/nodes/<id>` 结尾的挂载路径。若配置了严格的 CSP，需允许 index.html 中设置基准路径的内联脚本及同源 base。

主题包根目录包含 `komari-theme.json`、`preview.png` 和 `dist/`。在启用了 Komari 私有站点模式时，查看节点数据需要已认证会话或有效的临时分享会话。

项目采用 [MIT License](./LICENSE)；第三方国旗资源说明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

---

# Btop Minimal for Komari

A minimal Komari theme for personal monitoring, inspired by the classic command-line monitor btop.

![Btop Minimal theme preview](./preview.png)

## Features

- An adaptive node table: compact single rows on desktop, with automatic reflow for narrow screens.
- Preserves the Komari backend node order from `weight` and supports group filtering.
- Shows a compact quota progress bar for limited nodes and highlights usage above 80% in yellow.
- Combines live node metrics and latency history on one detail page, with six selectable time ranges.
- Gives each latency probe a stable dedicated color and supports layered multi-probe filtering.
- Uses only theme-local resources; there are no external icons or runtime dependencies.

## Controls

Use / or tap nodes to search by name, group or region. An empty search closes on blur or Enter. Press Esc or tap × to clear a filter. Tap `[?]` in the header or press ? for shortcuts. In detail, J/K switch nodes, 1–4 select the metric and arrow keys change the range. Tap to pin a time across metrics. Tap again or press Esc to release. MAX 3m AVG means the highest three-minute mean. Gray bands mark record gaps. ◐ marks a stalled agent. The title counts affected nodes across the list or for the selected node in detail.

## Installation

Download the latest `komari-btop-minimal.zip` from GitHub Releases and import it in the Komari administrator panel.

## Development

Node.js 22.12–24.x and npm 10–11 are required (see `.nvmrc` and `package.json`).

```bash
npm ci
npm run dev
npm run check
npm run package
```

`dev` and `build` automatically generate local flag assets from `flag-icons`; the running theme makes no external icon requests. `package` runs type checks and tests before creating `release/komari-btop-minimal.zip`.

For a mount such as `/monitor/`, strip the prefix when proxying pages, assets and APIs to Komari. Forward WebSocket upgrades on `/monitor/api/clients`. Mounts ending in `/nodes` or `/nodes/<id>` are reserved for routing. A strict CSP must allow the inline base setup in index.html and a same-origin base URI.

The installable package contains `komari-theme.json`, `preview.png`, and `dist/` at its root. A Komari private site requires an authenticated or valid temporary-share browser session to read node data.

This project is available under the [MIT License](./LICENSE). See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for local flag asset attribution.

## Browser regression tests

Run `npm run build` and `npx playwright install webkit chromium` first. Playwright is a development dependency only.

- `TEST_MOUNT=/ops/monitor npm run test:browser` exercises a nested mount.
- `npm run test:browser` checks both engines with simulated API data, including focus, pinned readings, mobile widths, search, filters and reconnects.
- `npm run test:soak` advances a deterministic timer queue for 24 simulated hours per WebKit view. This checks element and connection counts. It does not measure Safari GPU cost or wall-clock uptime.
- `NODES=100 node scripts/browser.mjs webkit` exercises a longer list. `SWITCHES=500 node scripts/browser.mjs detail` exercises repeated navigation. Chromium reports heap and listener counts after garbage collection.

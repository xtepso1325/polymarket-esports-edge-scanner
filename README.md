# Polymarket Esports Edge Scanner

Polymarket 电竞预测市场 Edge 扫描器，当前覆盖：

- League of Legends: <https://polymarket.com/esports/league-of-legends/games>
- Counter-Strike 2: <https://polymarket.com/esports/cs2/games>

它会打开 Polymarket 页面，捕获页面实际调用的 Gamma API 数据，提取活跃盘口、Volume、队伍名和 outcomePrices，然后用静态 Elo 估算胜率并输出日报格式。

## 快速开始

~~~bash
npm install
npm run scan
~~~

保存报告到 `reports/`：

~~~bash
npm run scan:save
~~~

自定义过滤条件：

~~~bash
node scanner.mjs --min-volume 10000 --max 8
~~~

默认不会把缺少 Elo 的 `low` 置信盘口纳入推荐，避免 50/50 占位制造假 Edge。研究全量盘口时可以显式打开：

~~~bash
node scanner.mjs --include-low
~~~

## 输出示例

~~~text
🎮 Polymarket 电竞日报 | 2026-05-21 15:50

【今日重点关注】
🥇 第1名 | LoL: BNK FEARX vs Hanwha Life Esports (BO3) - LCK Rounds 1-2
  市场定价: $0.14 (14%) → 我的估算: 29%
  Edge: +15%
  操作: 买入 BNK FEARX
  EV/注: +$0.150
  风险: 中
  数据: 实时盘口/Volume 来自 Polymarket；概率为 Elo 1580 vs 1750, BO3 p^1.3 normalized
  参考: https://polymarket.com/market/lol-fox1-hle1-2026-05-21

【市场总览】
LoL: 5个活跃盘口 | 最大交易量: $105.15K
CS2: 10个活跃盘口 | 最大交易量: $323.41K

⚠️ 风险提示：以上分析仅供参考，不构成财务建议。
~~~

## 模型

Elo 基准值内置在 `scanner.mjs`：

- LoL: T1, Gen.G, HLE, BNK FEARX, Nongshim Red Force, Kiwoom DRX, KT, GAM Esports, Fukuoka SB
- CS2: 100 Thieves, fnatic, Eternal Fire, Rune Eaters, Nemiga

单局胜率：

~~~text
p = 1 / (1 + 10 ^ ((elo_b - elo_a) / 400))
~~~

BO3 近似：

~~~text
P(series) = p^1.3 / (p^1.3 + (1-p)^1.3)
~~~

Edge 与 EV：

~~~text
Edge = model_probability - market_price
EV = p * (1 - price) - (1 - p) * price
~~~

## 数据置信度

- high: 双方都匹配到 Elo，Edge 可以进入主排序。
- medium: 只有一方匹配到 Elo，另一方按 1500 默认值估算。
- low: 双方都没有 Elo，只输出 50/50 占位；默认跳过，不能当作交易信号。

脚本会在报告中标明“实时盘口/Volume 来自 Polymarket；概率为估算”，避免把静态 Elo 当作实时战队新闻。

## 测试

~~~bash
npm test
~~~

## 风险

这只是研究和 paper trading 工具，不构成财务建议。预测市场可能归零，低流动性盘口滑点很大。实盘前至少复核：

- 阵容、替补、伤病、签证与赛程背靠背
- BO1/BO3/BO5、地图/边选、是否 live market
- 市场深度和实际成交价
- 同赛事/同队伍的相关仓位暴露

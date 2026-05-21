#!/usr/bin/env node
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';

export const GAME_URLS = {
  LoL: 'https://polymarket.com/esports/league-of-legends/games',
  CS2: 'https://polymarket.com/esports/cs2/games'
};

export const ELO_RATINGS = {
  't1': 1850,
  'gen.g': 1900,
  'gen.g esports': 1900,
  'hle': 1750,
  'hanwha life esports': 1750,
  'bnk fearx': 1580,
  'fearx': 1580,
  'nongshim red force': 1530,
  'nongshim esports academy': 1450,
  'nsrf': 1530,
  'kiwoom drx': 1520,
  'drx': 1520,
  'kt': 1580,
  'kt rolster': 1580,
  'gam esports': 1680,
  'gam': 1680,
  'fukuoka sb': 1500,
  'fukuoka softbank hawks gaming': 1500,
  '100 thieves': 1720,
  '100t': 1720,
  'fnatic': 1700,
  'eternal fire': 1580,
  'ef': 1580,
  'rune eaters': 1480,
  'nemiga': 1450
};

const DEFAULT_OPTIONS = {
  minVolume: 10000,
  maxRows: 8,
  timeoutMs: 35000,
  save: false,
  includeLow: false
};

function cleanTeamName(value) {
  return String(value || '')
    .replace(/^LoL:\s*/i, '')
    .replace(/^Counter-Strike(?:\s*2)?:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeKey(value) {
  return cleanTeamName(value)
    .toLowerCase()
    .replace(/[._-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getElo(teamName) {
  const key = normalizeKey(teamName);
  if (Object.hasOwn(ELO_RATINGS, key)) return ELO_RATINGS[key];
  for (const [alias, elo] of Object.entries(ELO_RATINGS)) {
    if (aliasMatches(key, alias)) return elo;
  }
  return null;
}

function aliasMatches(teamKey, alias) {
  const aliasKey = normalizeKey(alias);
  if (teamKey === aliasKey) return true;
  const aliasTokens = aliasKey.split(' ');
  if (aliasKey.length <= 3 || aliasTokens.some((token) => token.length <= 3)) {
    const teamTokens = new Set(teamKey.split(' '));
    return aliasTokens.every((token) => teamTokens.has(token));
  }
  return teamKey.includes(aliasKey) || aliasKey.includes(teamKey);
}

export function eloWinProb(eloA, eloB) {
  return 1 / (1 + Math.pow(10, (eloB - eloA) / 400));
}

export function bo3SeriesProb(gameProb) {
  const a = Math.pow(gameProb, 1.3);
  const b = Math.pow(1 - gameProb, 1.3);
  return a / (a + b);
}

export function estimateMatch(teamA, teamB) {
  const eloA = getElo(teamA);
  const eloB = getElo(teamB);
  if (eloA !== null && eloB !== null) {
    const gameA = eloWinProb(eloA, eloB);
    const probA = bo3SeriesProb(gameA);
    return {
      probA,
      probB: 1 - probA,
      confidence: 'high',
      source: 'Elo ' + eloA + ' vs ' + eloB + ', BO3 p^1.3 normalized',
      eloA,
      eloB
    };
  }
  if (eloA !== null || eloB !== null) {
    const fallbackElo = 1500;
    const gameA = eloWinProb(eloA ?? fallbackElo, eloB ?? fallbackElo);
    const probA = bo3SeriesProb(gameA);
    return {
      probA,
      probB: 1 - probA,
      confidence: 'medium',
      source: 'One-sided Elo with 1500 fallback: ' + (eloA ?? fallbackElo) + ' vs ' + (eloB ?? fallbackElo),
      eloA,
      eloB
    };
  }
  return {
    probA: 0.5,
    probB: 0.5,
    confidence: 'low',
    source: 'No Elo match; neutral 50/50 placeholder',
    eloA,
    eloB
  };
}

export function calcEv(prob, price) {
  return prob * (1 - price) - (1 - prob) * price;
}

function parseJsonMaybe(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    return JSON.parse(value);
  } catch {
    return [];
  }
}

function marketUrl(event, market) {
  const slug = event?.slug || market?.slug;
  return slug ? 'https://polymarket.com/market/' + slug : 'https://polymarket.com/esports';
}

function parseEventTeams(event) {
  const title = cleanTeamName(event.title || event.question || '');
  const match = title.match(/^(.+?)\s+v(?:s\.?|\.)\s+(.+?)(?:\s+\(|\s+-|$)/i);
  if (!match) return null;
  return [cleanTeamName(match[1]), cleanTeamName(match[2])];
}

function isExpectedEsportsEvent(event, league) {
  const title = String(event?.title || event?.question || '').toLowerCase();
  if (league === 'LoL') return title.startsWith('lol:');
  if (league === 'CS2') return title.startsWith('counter-strike:') || title.startsWith('counter-strike 2:');
  return false;
}

function isSeriesMarket(market) {
  const q = String(market?.question || '').toLowerCase();
  if (!q) return false;
  if (/game\s*[12345]/i.test(q)) return false;
  if (q.includes('handicap') || q.includes('over/under') || q.includes('total maps')) return false;
  return q.includes('(bo3)') || q.includes('(bo5)') || q.includes('series') || !q.includes('winner');
}

function bestMarket(event) {
  const markets = Array.isArray(event.markets) ? event.markets : [];
  const candidates = markets
    .filter((m) => parseJsonMaybe(m.outcomePrices).length >= 2)
    .filter((m) => Number(m.volume || m.volumeNum || 0) > 0);
  return (
    candidates.find(isSeriesMarket) ||
    candidates.find((m) => /winner/i.test(m.question || '') && !/game\s*[12345]/i.test(m.question || '')) ||
    candidates[0] ||
    null
  );
}

async function fetchFullEvent(slug) {
  if (!slug) return null;
  const url = 'https://gamma-api.polymarket.com/events?slug=' + encodeURIComponent(slug);
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!res.ok) return null;
  const body = await res.json();
  return Array.isArray(body) ? body[0] : body?.events?.[0] || body?.data?.[0] || null;
}

async function fetchEventsFromPage(browser, league, url, timeoutMs) {
  const page = await browser.newPage();
  const seen = new Map();
  page.on('response', async (res) => {
    const responseUrl = res.url();
    if (!responseUrl.includes('gamma-api.polymarket.com')) return;
    if (responseUrl.includes('comments') || responseUrl.includes('is-logged-in')) return;
    try {
      const body = await res.json();
      const events = Array.isArray(body?.events) ? body.events : Array.isArray(body) ? body : [];
      for (const event of events) {
        if (!event?.slug || !event?.title) continue;
        if (!isExpectedEsportsEvent(event, league)) continue;
        seen.set(event.slug, { ...event, league });
      }
    } catch {
      // Ignore non-JSON responses.
    }
  });
  await page.goto(url, { waitUntil: 'load', timeout: timeoutMs });
  await page.waitForTimeout(6000);
  await page.close();
  return [...seen.values()];
}

async function collectEvents(options) {
  const browser = await chromium.launch({ headless: true });
  try {
    const batches = [];
    for (const [league, url] of Object.entries(GAME_URLS)) {
      batches.push(await fetchEventsFromPage(browser, league, url, options.timeoutMs));
    }
    const events = batches.flat();
    const uniqueEvents = [...new Map(events.map((event) => [event.slug, event])).values()];
    const hydrated = [];
    for (const event of uniqueEvents) {
      const initial = bestMarket(event);
      if (initial && isSeriesMarket(initial)) {
        hydrated.push(event);
        continue;
      }
      const full = await fetchFullEvent(event.slug);
      hydrated.push(full ? { ...full, league: event.league } : event);
    }
    return hydrated;
  } finally {
    await browser.close();
  }
}

function buildRows(events, options) {
  const rows = [];
  let skippedLowConfidence = 0;
  const overview = {
    LoL: { count: 0, maxVolume: 0 },
    CS2: { count: 0, maxVolume: 0 }
  };
  for (const event of events) {
    const league = event.league || (String(event.title || '').toLowerCase().includes('counter') ? 'CS2' : 'LoL');
    const eventVolume = Number(event.volume || event.volumeNum || 0);
    if (overview[league]) {
      overview[league].count += 1;
      overview[league].maxVolume = Math.max(overview[league].maxVolume, eventVolume);
    }
    if (eventVolume < options.minVolume) continue;
    const teams = parseEventTeams(event);
    if (!teams) continue;
    const market = bestMarket(event);
    if (!market) continue;
    const prices = parseJsonMaybe(market.outcomePrices).map(Number);
    const outcomes = parseJsonMaybe(market.outcomes);
    if (prices.length < 2 || prices.some((p) => !Number.isFinite(p) || p <= 0 || p >= 1)) continue;
    const [teamA, teamB] = teams;
    const model = estimateMatch(teamA, teamB);
    if (model.confidence === 'low' && !options.includeLow) {
      skippedLowConfidence += 1;
      continue;
    }
    const sides = [
      { team: outcomes[0] || teamA, price: prices[0], prob: model.probA },
      { team: outcomes[1] || teamB, price: prices[1], prob: model.probB }
    ].map((side) => ({
      ...side,
      edge: side.prob - side.price,
      ev: calcEv(side.prob, side.price)
    }));
    const best = sides.sort((a, b) => b.edge - a.edge)[0];
    rows.push({
      league,
      eventTitle: cleanTeamName(event.title || market.question),
      time: event.startDate || event.startTime || event.endDate || '',
      volume: eventVolume,
      marketQuestion: market.question,
      url: marketUrl(event, market),
      model,
      best,
      prices,
      outcomes
    });
  }
  rows.sort((a, b) => {
    const confidenceWeight = { high: 2, medium: 1, low: 0 };
    return (b.best.edge - a.best.edge) || (confidenceWeight[b.model.confidence] - confidenceWeight[a.model.confidence]) || (b.volume - a.volume);
  });
  return { rows: rows.slice(0, options.maxRows), overview, skippedLowConfidence };
}

function usd(value) {
  if (!Number.isFinite(value)) return '$0';
  if (value >= 1000000) return '$' + (value / 1000000).toFixed(2) + 'M';
  if (value >= 1000) return '$' + (value / 1000).toFixed(2) + 'K';
  return '$' + value.toFixed(0);
}

function pct(value) {
  return Math.round(value * 100) + '%';
}

function signedPct(value) {
  return (value >= 0 ? '+' : '') + Math.round(value * 100) + '%';
}

function signedUsd(value) {
  return (value >= 0 ? '+' : '') + '$' + value.toFixed(3);
}

export function formatReport({ rows, overview, skippedLowConfidence = 0 }, now = new Date()) {
  const dt = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(now).replace(' ', ' ');
  const medals = ['🥇', '🥈', '🥉', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣'];
  const lines = ['🎮 Polymarket 电竞日报 | ' + dt, '', '【今日重点关注】'];
  if (rows.length === 0) {
    lines.push('暂无满足流动性与价格条件的 LoL/CS2 盘口。');
  }
  if (skippedLowConfidence > 0) {
    lines.push('已跳过 ' + skippedLowConfidence + ' 个缺少 Elo 的低置信盘口，避免用 50/50 占位制造假 Edge。');
    lines.push('');
  }
  rows.forEach((row, index) => {
    const risk =
      row.model.confidence === 'high'
        ? '中'
        : row.model.confidence === 'medium'
          ? '中高（对手 Elo 使用默认 1500）'
          : '高（缺少 Elo，估算仅占位）';
    lines.push((medals[index] || String(index + 1) + '.') + ' 第' + (index + 1) + '名 | ' + row.eventTitle);
    lines.push('  市场定价: $' + row.best.price.toFixed(2) + ' (' + pct(row.best.price) + ') → 我的估算: ' + pct(row.best.prob));
    lines.push('  Edge: ' + signedPct(row.best.edge));
    lines.push('  操作: 买入 ' + row.best.team);
    lines.push('  EV/注: ' + signedUsd(row.best.ev));
    lines.push('  风险: ' + risk);
    lines.push('  数据: 实时盘口/Volume 来自 Polymarket；概率为 ' + row.model.source);
    lines.push('  参考: ' + row.url);
    lines.push('');
  });
  lines.push('【市场总览】');
  lines.push('LoL: ' + overview.LoL.count + '个活跃盘口 | 最大交易量: ' + usd(overview.LoL.maxVolume));
  lines.push('CS2: ' + overview.CS2.count + '个活跃盘口 | 最大交易量: ' + usd(overview.CS2.maxVolume));
  lines.push('');
  lines.push('⚠️ 风险提示：以上分析仅供参考，不构成财务建议。预测市场单注最大亏损为本金归零，开赛前需复核阵容、地图/赛制和盘口滑点。');
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = { ...DEFAULT_OPTIONS };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--save') options.save = true;
    if (arg === '--include-low') options.includeLow = true;
    if (arg === '--min-volume') options.minVolume = Number(argv[++i]);
    if (arg === '--max') options.maxRows = Number(argv[++i]);
    if (arg === '--timeout-ms') options.timeoutMs = Number(argv[++i]);
  }
  return options;
}

async function saveReport(report) {
  const dir = path.join(process.cwd(), 'reports');
  await fs.mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, 'edge-report-' + stamp + '.txt');
  await fs.writeFile(file, report, 'utf8');
  return file;
}

export async function run(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  const events = await collectEvents(options);
  const result = buildRows(events, options);
  const report = formatReport(result);
  console.log(report);
  if (options.save) {
    const file = await saveReport(report);
    console.error('Saved report: ' + file);
  }
  return result;
}

const entryPath = process.argv[1] ? 'file:///' + process.argv[1].replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1:') : '';
if (import.meta.url.toLowerCase() === entryPath.toLowerCase()) {
  run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

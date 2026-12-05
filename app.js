'use strict';
const $ = id => document.getElementById(id);
const periods = [{minutes: 1440, label: '1 日'}, {minutes: 240, label: '4 小时'}, {minutes: 60, label: '1 小时'}, {minutes: 15, label: '15 分钟'}];
const pairs = ['XBTUSD', 'ETHUSD', 'SOLUSD'];
const kinds = ['买入', '卖出', '止损', '止盈', '观望'];
const candlesPerChart = 240;
const key = 'resonance-journal-v1';
const date = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
const stamp = seconds => date.format(seconds * 1000);
const calendarDay = seconds => new Date((seconds + 28800) * 1000).toISOString().slice(0, 10);
const fullStamp = seconds => new Date((seconds + 28800) * 1000).toISOString().slice(0, 16).replace('T', ' ');
const price = n => n.toLocaleString('en-US', {maximumFractionDigits: 8});
let entries = [];
let selection = null;
let groupBefore = Infinity;
let pending = null;
let request = null;
let activePair = '';
let archiveMode = false;
let chartNavigation = 0;
let expandedPanel = null;
try { entries = JSON.parse(localStorage.getItem(key) || '[]').filter(valid); }
catch { $('storage').textContent = '无法读取本机标记。'; }

const panels = periods.map(period => {
  const wrapper = document.createElement('section');
  wrapper.className = 'panel';
  const title = document.createElement('h2');
  title.textContent = period.label;
  const navigation = document.createElement('div');
  navigation.className = 'chart-navigation';
  navigation.setAttribute('role', 'group');
  navigation.setAttribute('aria-label', `${period.label}行情翻页`);
  const [older, newer, latest] = ['更早', '更新', '回到最新'].map(label => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('aria-label', `${period.label} ${label}`);
    navigation.append(button);
    return button;
  });
  const expand = document.createElement('button');
  expand.type = 'button';
  expand.textContent = '全屏';
  navigation.append(expand);
  const zoomLabel = document.createElement('span');
  zoomLabel.className = 'zoom-count';
  navigation.append(zoomLabel);
  const canvas = document.createElement('canvas');
  const candleTime = document.createElement('time');
  candleTime.className = 'candle-time';
  candleTime.hidden = true;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', `${period.label} K 线，成交量和 MACD。按 Enter 选中可见末根 K 线`);
  wrapper.append(title, navigation, candleTime, canvas);
  $('charts').append(wrapper);
  const panel = {...period, wrapper, canvas, candleTime, older, newer, latest, expand, zoomLabel, size: candlesPerChart, before: Infinity, bars: [], visible: [], plotWidth: 0};
  expand.onclick = () => setExpanded(expandedPanel === panel ? null : panel);
  expand.setAttribute('aria-label', `${period.label} 全屏`);
  expand.setAttribute('aria-pressed', 'false');
  older.onclick = () => movePanel(panel, -1);
  newer.onclick = () => movePanel(panel, 1);
  latest.onclick = () => { panel.before = Infinity; renderCharts(); };
  addChartDrag(panel);
  canvas.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) selectBar(panel, panel.visible.at(-1));
    }
  });
  new ResizeObserver(() => draw(panel)).observe(canvas);
  return panel;
});

function addChartDrag(panel) {
  const {canvas} = panel;
  let gesture = null;
  canvas.addEventListener('pointerdown', event => {
    if (gesture || event.button !== 0 || !panel.visible.length) return;
    const offset = event.clientX - canvas.getBoundingClientRect().left - 4;
    const bars = chartHistory(panel);
    const {first, end, last} = pageState(bars, panel.before, panel.size, panel.minutes);
    const visibleBarWidth = panel.plotWidth / panel.visible.length;
    // A linked view can show just one candle at the start of the archive.
    // Keep drag sensitivity independent of the number of visible candles.
    const pixelsPerBar = panel.plotWidth / panel.size;
    gesture = {id: event.pointerId, x: event.clientX, y: event.clientY, first, end, last, bars, pixelsPerBar,
      bar: offset >= 0 && offset < panel.plotWidth ? panel.visible[Math.floor(offset / visibleBarWidth)] : null, dragged: false};
    canvas.setPointerCapture(event.pointerId);
  });
  function move(event) {
    if (gesture?.id !== event.pointerId) return;
    const delta = event.clientX - gesture.x;
    if (!gesture.dragged) {
      const vertical = Math.abs(event.clientY - gesture.y);
      if (vertical >= 8 && vertical > Math.abs(delta)) { gesture = null; return; }
      if (Math.abs(delta) < 5) return;
      gesture.dragged = true;
      chartNavigation++;
      canvas.classList.add('dragging');
    }
    const end = Math.max(gesture.first, Math.min(gesture.last, gesture.end - Math.round(delta / gesture.pixelsPerBar)));
    const before = end === gesture.last ? Infinity : gesture.bars[end].time;
    if (before !== panel.before) {
      panel.before = before;
      renderCharts();
    }
  }
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', event => {
    move(event);
    if (gesture?.id !== event.pointerId) return;
    const {dragged, bar} = gesture;
    gesture = null;
    canvas.classList.remove('dragging');
    if (!dragged) selectBar(panel, bar);
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(type, event => {
      if (gesture?.id === event.pointerId) {
        gesture = null;
        canvas.classList.remove('dragging');
      }
    });
  }
}

function setExpanded(panel) {
  const previous = expandedPanel;
  if (previous) {
    previous.wrapper.classList.remove('expanded-chart');
    previous.expand.textContent = '全屏';
    previous.expand.setAttribute('aria-label', `${previous.label} 全屏`);
    previous.expand.setAttribute('aria-pressed', 'false');
  }
  expandedPanel = panel;
  document.body.classList.toggle('chart-expanded', Boolean(panel));
  $('charts').classList.toggle('has-expanded-chart', Boolean(panel));
  $('charts').previousElementSibling.inert = Boolean(panel);
  for (let sibling = $('charts').nextElementSibling; sibling; sibling = sibling.nextElementSibling) sibling.inert = Boolean(panel);
  if (panel) {
    panel.wrapper.classList.add('expanded-chart');
    panel.expand.textContent = '退出全屏';
    panel.expand.setAttribute('aria-label', `${panel.label} 退出全屏`);
    panel.expand.setAttribute('aria-pressed', 'true');
  }
  (panel || previous)?.expand.focus({preventScroll: true});
}

function chartHistory(panel) {
  if (!$('shared-history').checked || panels.some(item => !item.bars.length)) return panel.bars;
  const start = Math.max(...panels.map(item => item.bars[0].time));
  return panel.bars.filter(bar => bar.time + panel.minutes * 60 > start);
}

function dailyTargets(bar) {
  const targets = panels.filter(panel => panel.minutes !== 1440)
    .map(panel => ({panel, history: chartHistory(panel)}));
  const candidates = targets.at(-1).history;
  for (const candle of candidates) {
    if (candle.time < bar.time) continue;
    if (candle.time >= bar.time + 86400) break;
    const matches = targets.map(({panel, history}) => ({panel, match: history.find(item =>
      item.time <= candle.time && candle.time < item.time + panel.minutes * 60)}));
    if (matches.every(({match}) => match)) return {matches, time: candle.time};
  }
  return null;
}

function pageState(bars, before, size = candlesPerChart, minutes) {
  const last = bars.length - 1;
  const first = minutes === 1440 ? Math.min(size, bars.length) - 1 : Math.min(0, last);
  const next = bars.findIndex(bar => bar.time > before);
  const end = Math.max(first, next === -1 ? last : next - 1);
  return {first, last, end, size, step: Math.max(1, Math.floor(size / 2))};
}

function pageTarget(bars, before, direction, size, minutes) {
  const {first, last, end, step} = pageState(bars, before, size, minutes);
  const target = Math.max(first, Math.min(last, end + direction * step));
  return target === last ? Infinity : bars[target].time;
}

function movePanel(panel, direction) {
  panel.before = pageTarget(chartHistory(panel), panel.before, direction, panel.size, panel.minutes);
  renderCharts();
}

function moveGroup(direction) {
  groupBefore = pageTarget(chartHistory(panels.at(-1)), groupBefore, direction);
  panels.forEach(panel => { panel.before = groupBefore; });
  renderCharts();
}

function indicators(rows, live = false) {
  let fast = Number(rows[0][4]);
  let slow = fast;
  let dea = 0;
  return rows.map(([time, open, high, low, close, , volume], index) => {
    close = Number(close);
    fast += (close - fast) * 2 / 13;
    slow += (close - slow) * 2 / 27;
    const dif = fast - slow;
    dea += (dif - dea) * 2 / 10;
    return {time, open: Number(open), high: Number(high), low: Number(low), close, volume: Number(volume), dif, dea, hist: 2 * (dif - dea), live: live && index === rows.length - 1};
  });
}

async function load() {
  request?.abort();
  const current = new AbortController();
  request = current;
  const pair = $('pair').value;
  if (pair !== activePair || archiveMode) {
    panels.forEach(panel => { panel.bars = []; panel.before = Infinity; });
    groupBefore = Infinity;
    selection = null;
    render();
  }
  $('status').textContent = '正在读取真实行情…';
  const timeout = setTimeout(() => current.abort(), 12000);
  try {
    const results = await Promise.all(periods.map(async ({minutes}) => {
      const response = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=${minutes}`, {signal: current.signal});
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (data.error?.length) throw Error(data.error.join(', '));
      const rows = Object.entries(data.result).find(([name]) => name !== 'last')?.[1];
      if (!rows?.length) throw Error('没有返回 K 线');
      return indicators(rows, true);
    }));
    if (request !== current) return;
    panels.forEach((panel, index) => { panel.bars = results[index]; });
    activePair = pair;
    archiveMode = false;
    if (selection) {
      const panel = panels.find(panel => panel.minutes === selection.minutes);
      selection = panel.bars.some(bar => bar.time === selection.time) ? selection : null;
    }
    $('status').textContent = `行情读取于 ${stamp(Date.now() / 1000)}（北京时间） · 末根为进行中 · MACD 12/26/9`;
    render();
  } catch (error) {
    if (request === current) $('status').textContent = `行情读取失败${error.name === 'AbortError' ? '（请求超时）' : `（${error.message}）`}。可点刷新重试。`;
  } finally { clearTimeout(timeout); }
}

async function loadArchive(dailySelection = null) {
  const navigationAtStart = chartNavigation;
  const input = $('history-date');
  if (!input.reportValidity()) return;
  const day = input.value;
  const pair = $('pair').value;
  const month = Number(day.slice(5, 7));
  const months = [];
  // An explicit history request loads the whole review range so the daily chart can scroll through it.
  const firstMonth = dailySelection ? Math.max(1, month - 3) : 1;
  const lastMonth = dailySelection ? Math.min(9, month + 1) : 9;
  for (let index = firstMonth; index <= lastMonth; index++) {
    months.push(`2026-${String(index).padStart(2, '0')}`);
  }
  request?.abort();
  const current = new AbortController();
  request = current;
  if (pair !== activePair) {
    panels.forEach(panel => { panel.bars = []; panel.before = Infinity; });
    groupBefore = Infinity;
    selection = null;
    render();
  }
  $('status').textContent = `正在加载 ${day} 附近的 Kraken 历史行情…`;
  const timeout = setTimeout(() => current.abort(), 15000);
  try {
    const archives = await Promise.all(months.map(async label => {
      const response = await fetch(`history/${pair}/${label}.json`, {signal: current.signal});
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      return response.json();
    }));
    if (request !== current) return;
    if (dailySelection && (selection !== dailySelection || chartNavigation !== navigationAtStart)) {
      $('status').textContent = '已手动查看其他位置，取消这次历史定位。';
      return;
    }
    const start = Date.parse(`${day}T00:00:00+08:00`) / 1000;
    const end = start + 86399;
    const results = panels.map(panel => {
      const rows = archives.flatMap(archive => archive[panel.minutes]);
      if (!rows.some(row => row[0] >= start && row[0] <= end)) throw Error(`${panel.label}缺少该日行情`);
      return indicators(rows.map(([time, open, high, low, close, volume]) => [time, open, high, low, close, null, volume]));
    });
    panels.forEach((panel, index) => {
      // Linked history fills the intraday charts without replacing the daily viewport.
      if (dailySelection && panel.minutes === 1440) return;
      panel.bars = results[index];
      panel.before = end;
    });
    groupBefore = end;
    selection = null;
    activePair = pair;
    archiveMode = true;
    $('status').textContent = `Kraken 历史档案 · 已定位 ${day}（北京时间） · MACD 12/26/9`;
    render();
    if (dailySelection) selectBar(panels[0], panels[0].bars.find(bar => bar.time === dailySelection.time), false);
  } catch (error) {
    if (request === current) $('status').textContent = `历史行情读取失败${error.name === 'AbortError' ? '（请求超时）' : `（${error.message}）`}。`;
  } finally { clearTimeout(timeout); }
}

function draw(panel) {
  const {canvas} = panel;
  const {width, height} = canvas.getBoundingClientRect();
  const scale = devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const history = chartHistory(panel);
  const {end, size} = pageState(history, panel.before, panel.size, panel.minutes);
  const bars = history.slice(Math.max(0, end + 1 - size), end + 1);
  panel.visible = bars;
  if (!bars.length || width < 70) return;
  const w = width - 51;
  panel.plotWidth = w;
  const step = w / bars.length;
  const x = i => 4 + (i + 0.5) * step;
  const priceBottom = height * .53;
  const volumeBottom = height * .72;
  const zero = height * .84;
  const top = 10;
  const min = Math.min(...bars.map(b => b.low));
  const max = Math.max(...bars.map(b => b.high));
  const y = value => priceBottom - (value - min) / (max - min || 1) * (priceBottom - top);
  const volumeMax = Math.max(1, ...bars.map(b => b.volume));
  const macdMax = Math.max(Number.EPSILON, ...bars.flatMap(b => [Math.abs(b.hist), Math.abs(b.dif), Math.abs(b.dea)]));
  const macdY = value => zero - value / macdMax * height * .085;
  const selectedTime = selection?.targets.get(panel.minutes);
  const line = (x1, y1, x2, y2, color) => {
    ctx.strokeStyle = color;
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  };
  ctx.font = '10px system-ui';
  ctx.fillStyle = '#a4b6c0';
  for (const value of [max, (min + max) / 2, min]) {
    line(4, y(value), w + 4, y(value), '#2c3a45');
    ctx.fillText(new Intl.NumberFormat('en', {notation: 'compact', maximumSignificantDigits: 4}).format(value), w + 7, y(value) + 3);
  }
  ctx.fillText('成交量', w + 7, volumeBottom - 8);
  ctx.fillText('MACD', w + 7, zero + 3);
  line(4, zero, w + 4, zero, '#2c3a45');
  bars.forEach((bar, i) => {
    const color = bar.close >= bar.open ? '#53d6a5' : '#fa7c85';
    ctx.globalAlpha = bar.live ? .58 : 1;
    line(x(i), y(bar.high), x(i), y(bar.low), color);
    ctx.fillStyle = color;
    const body = Math.max(1, step * .68);
    ctx.fillRect(x(i) - body / 2, Math.min(y(bar.open), y(bar.close)), body, Math.max(1, Math.abs(y(bar.close) - y(bar.open))));
    const vol = bar.volume / volumeMax * height * .13;
    ctx.fillRect(x(i) - body / 2, volumeBottom - vol, body, vol);
    ctx.fillStyle = bar.hist >= 0 ? '#419f86' : '#c25e72';
    ctx.fillRect(x(i) - body / 2, Math.min(zero, macdY(bar.hist)), body, Math.abs(zero - macdY(bar.hist)));
    ctx.globalAlpha = 1;
    if (i > 0) {
      line(x(i - 1), macdY(bars[i - 1].dif), x(i), macdY(bar.dif), '#eac471');
      line(x(i - 1), macdY(bars[i - 1].dea), x(i), macdY(bar.dea), '#85a6ff');
    }
    if (selectedTime >= bar.time && selectedTime < bar.time + panel.minutes * 60) line(x(i), top, x(i), height - 14, '#d7e7f088');
  });
  for (const entry of entries) {
    if (entry.pair !== activePair || entry.minutes !== panel.minutes) continue;
    const i = bars.findIndex(bar => bar.time === entry.time);
    if (i < 0) continue;
    const markY = Math.min(priceBottom - 4, Math.max(top + 4, y(entry.price)));
    ctx.fillStyle = '#ffd276';
    ctx.beginPath(); ctx.arc(x(i), markY, 4, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = '#a4b6c0';
  ctx.fillText(stamp(bars[0].time), 4, height - 4);
  if (width > 218) {
    ctx.textAlign = 'right';
    ctx.fillText(stamp(bars.at(-1).time), w + 4, height - 4);
  }
}

function valid(entry) {
  return entry && typeof entry.id === 'string' && entry.id.length <= 100 && pairs.includes(entry.pair) && periods.some(p => p.minutes === entry.minutes) && Number.isInteger(entry.time) && entry.time > 0 && entry.time < 4102444800 && kinds.includes(entry.kind) && Number.isFinite(entry.price) && entry.price > 0 && typeof entry.note === 'string' && entry.note.length <= 2000;
}

function save(next) {
  localStorage.setItem(key, JSON.stringify(next));
  entries = next;
  render();
}

function selectBar(panel, bar, fetchHistory = true) {
  if (!bar) return;
  const targets = new Map([[panel.minutes, bar.time]]);
  let linkedTime = null;
  if (panel.minutes === 1440) {
    const alignment = dailyTargets(bar);
    if (alignment) {
      linkedTime = alignment.time;
      for (const {panel: target, match} of alignment.matches) {
        target.before = match.time;
        targets.set(target.minutes, match.time);
      }
    }
  }
  selection = {minutes: panel.minutes, time: bar.time, targets, linkedTime};
  renderCharts();
  if (fetchHistory && panel.minutes === 1440 && linkedTime === null) {
    const input = $('history-date');
    const day = calendarDay(bar.time);
    if (day >= input.min && day <= input.max) {
      input.value = day;
      $('selection').textContent = `正在补载 ${day} 的短周期行情…`;
      loadArchive(selection);
    }
  }
}

function markSelection(kind) {
  if (!selection) return;
  const panel = panels.find(item => item.minutes === selection.minutes);
  const bar = panel.bars.find(item => item.time === selection.time);
  if (!bar) return;
  edit({id: crypto.randomUUID(), pair: activePair, minutes: panel.minutes, time: bar.time, price: bar.close, kind, note: ''}, bar);
}

function edit(entry, bar) {
  if (!entry) return;
  pending = entry;
  $('context').textContent = `${entry.pair.replace('XBT', 'BTC')} · ${periods.find(p => p.minutes === entry.minutes).label} · ${stamp(entry.time)} 北京时间${bar ? ` · ${bar.live ? '进行中' : '已收盘'} · 收 ${price(bar.close)} · 量 ${price(bar.volume)} · DIF ${price(bar.dif)} · DEA ${price(bar.dea)}` : ''}`;
  const fields = $('form').elements;
  fields.kind.value = entry.kind;
  fields.price.value = entry.price;
  fields.note.value = entry.note;
  $('form-error').textContent = '';
  $('editor').showModal();
}

function renderCharts() {
  for (const panel of panels) {
    const history = chartHistory(panel);
    const {first, last, end} = pageState(history, panel.before, panel.size, panel.minutes);
    const atStart = first >= 0 && end === first;
    panel.zoomLabel.textContent = `显示 ${panel.size} 根${atStart ? ` · 已到最早 ${stamp(history[0].time)}` : ''}`;
    panel.older.disabled = end <= first;
    panel.newer.disabled = end >= last;
    panel.latest.disabled = end >= last;
    const selectedTime = selection?.targets.get(panel.minutes);
    panel.candleTime.hidden = selectedTime === undefined;
    if (selectedTime !== undefined) {
      panel.candleTime.dateTime = new Date(selectedTime * 1000).toISOString();
      panel.candleTime.textContent = `开盘 ${fullStamp(selectedTime)}（北京时间）`;
    }
    draw(panel);
  }
  const {first, last, end} = pageState(chartHistory(panels.at(-1)), groupBefore);
  $('older').disabled = end <= first;
  $('newer').disabled = end >= last;
  $('latest').disabled = panels.every(panel => panel.before === Infinity);
  for (const id of ['mark-buy', 'mark-sell', 'mark-other']) $(id).disabled = !selection;
  const period = periods.find(item => item.minutes === selection?.minutes);
  const linkStatus = period?.minutes !== 1440 ? '' : selection.linkedTime === null
    ? ' · 该日没有三个短周期共同覆盖的行情'
    : ` · 三图已定位至 ${stamp(selection.linkedTime)}`;
  $('selection').textContent = selection
    ? `已选 ${period.label} K 线 · ${fullStamp(selection.time)}（北京时间）${linkStatus}`
    : '点日 K 联动其他三图。三个短周期都有对应行情时会一起跳转。';
}

function render() {
  renderCharts();
  const shown = entries.filter(entry => entry.pair === $('pair').value).sort((a, b) => b.time - a.time);
  $('notes').replaceChildren();
  if (!shown.length) $('notes').textContent = '该品种暂无标记。';
  for (const entry of shown) {
    const row = document.createElement('article');
    row.className = 'entry';
    const title = document.createElement('strong');
    title.textContent = `${entry.kind} · ${price(entry.price)} · ${periods.find(p => p.minutes === entry.minutes).label} · ${stamp(entry.time)}`;
    const note = document.createElement('p');
    note.textContent = entry.note;
    const change = document.createElement('button');
    change.textContent = '编辑';
    change.onclick = () => edit(entry);
    const remove = document.createElement('button');
    remove.textContent = '删除';
    remove.onclick = () => {
      if (!confirm('删除这条交易标记？')) return;
      try { save(entries.filter(item => item.id !== entry.id)); }
      catch { $('storage').textContent = '删除失败，浏览器存储不可用。'; }
    };
    row.append(title, note, change, remove);
    $('notes').append(row);
  }
}

$('form').onsubmit = event => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const entry = {...pending, kind: data.get('kind'), price: Number(data.get('price')), note: data.get('note').trim()};
  if (!valid(entry)) return;
  try {
    save([...entries.filter(item => item.id !== entry.id), entry]);
    $('editor').close();
  } catch { $('form-error').textContent = '保存失败，浏览器存储不可用或空间不足。'; }
};
$('cancel').onclick = () => $('editor').close();
$('mark-buy').onclick = () => markSelection('买入');
$('mark-sell').onclick = () => markSelection('卖出');
$('mark-other').onclick = () => markSelection('观望');
$('pair').onchange = () => archiveMode ? loadArchive() : load();
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && expandedPanel) setExpanded(null);
});
$('shared-history').onchange = () => {
  selection = null;
  $('latest').onclick();
};
$('refresh').onclick = load;
$('load-history').onclick = () => loadArchive();
$('latest').onclick = () => {
  groupBefore = Infinity;
  panels.forEach(panel => { panel.before = Infinity; });
  renderCharts();
};
$('older').onclick = () => moveGroup(-1);
$('newer').onclick = () => moveGroup(1);
$('backup').onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify({version: 1, entries}, null, 2)], {type: 'application/json'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'resonance-journal.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
$('restore').onchange = async event => {
  const input = event.currentTarget;
  if (!input.files.length) return;
  try {
    const file = input.files[0];
    const backup = JSON.parse(await file.text());
    if (backup.version !== 1 || !Array.isArray(backup.entries) || !backup.entries.every(valid)) throw Error('备份格式无效');
    const merged = new Map(entries.map(entry => [entry.id, entry]));
    backup.entries.forEach(entry => { if (!merged.has(entry.id)) merged.set(entry.id, entry); });
    const added = merged.size - entries.length;
    save([...merged.values()]);
    $('storage').textContent = `已导入 ${added} 条新标记。`;
  } catch { $('storage').textContent = '导入失败，请检查备份文件和浏览器存储。'; }
  finally { input.value = ''; }
};
render();
load();

"use strict";

const HEADER = ["종목명", "시장", "상장일", "기관경쟁률", "의무보유확약비율"];
const SAMPLE = `${HEADER.join(",")}
가상기업 A,KOSDAQ,2026-09-11,712.5:1,24.3%
가상기업 B,코스피,2026-09-18,315.8:1,11.4%
가상기업 C,코스닥,2026-10-08,"1,040.2:1",42.1%
가상기업 D,KOSPI,2026-10-24,156:1,5.2%
가상기업 E,KOSDAQ,2026-11-04,832.4:1,36.8%
가상기업 F,KOSDAQ,2026-11-13,498.2:1,18.6%
가상기업 G,KOSPI,2026-11-26,645.9:1,30.1%
가상기업 H,KOSDAQ,2026-12-03,92:1,0%`;

function parseCsv(input) {
  const source = input.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const rows = [];
  let cells = [];
  let value = "";
  let quoted = false;
  let closed = false;
  let line = 1;
  let rowStart = line;

  for (let i = 0; i <= source.length; i++) {
    const char = source[i] ?? "\n";
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        value += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
        closed = true;
      } else {
        value += char;
        if (char === "\n") line++;
      }
      continue;
    }

    if (char === "," || char === "\n") {
      cells.push(value.trim());
      value = "";
      closed = false;
      if (char === "\n") {
        if (cells.some(Boolean) || cells.length > 1) rows.push({ line: rowStart, cells });
        cells = [];
        rowStart = ++line;
      }
    } else if (char === '"' && !closed && !value.trim()) {
      value = "";
      quoted = true;
    } else if (char === '"' || (closed && !/\s/.test(char))) {
      throw new Error(`${line}행의 따옴표 형식을 확인하세요.`);
    } else if (!closed) {
      value += char;
    }
  }

  if (quoted) throw new Error(`${rowStart}행의 따옴표가 닫히지 않았습니다.`);
  return rows;
}

function parseDate(raw) {
  const parts = /^(\d{4})[-./]\s*(\d{1,2})[-./]\s*(\d{1,2})\.?$/.exec(raw);
  if (!parts) return null;
  const [, year, month, day] = parts;
  const date = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

function parseMetric(raw, suffix, max = Infinity) {
  const value = raw.replace(suffix, "").trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) return null;
  const result = Number(value.replaceAll(",", ""));
  return Number.isFinite(result) && result <= max ? result : null;
}

function normalizeCsv(input) {
  const [header, ...data] = parseCsv(input);
  const key = (cell) => cell.replace(/\s+/g, "");
  const columns = header?.cells.map(key) ?? [];
  const indices = HEADER.map((label) => columns.indexOf(label));
  if (indices.includes(-1) || HEADER.some((label) => columns.indexOf(label) !== columns.lastIndexOf(label))) {
    throw new Error("종목명, 시장, 상장일, 기관경쟁률, 의무보유확약비율 열이 모두 한 번씩 필요합니다.");
  }

  const accepted = [];
  const rejected = [];
  const seen = new Set();

  for (const { cells, line } of data) {
    const [name, rawMarket, rawDate, rawCompetition, rawLockup] = indices.map((i) => cells[i] ?? "");
    const market = { 코스피: "KOSPI", 코스닥: "KOSDAQ", KOSPI: "KOSPI", KOSDAQ: "KOSDAQ" }[rawMarket.toUpperCase()];
    const date = parseDate(rawDate);
    const competition = parseMetric(rawCompetition, /\s*:\s*1$/);
    const lockup = parseMetric(rawLockup, /%$/, 100);
    const identity = `${name}\u0000${market}\u0000${date}`;

    let reason = "";
    if (cells.length !== columns.length) reason = "열 개수가 헤더와 다릅니다.";
    else if (!name) reason = "종목명이 비어 있습니다.";
    else if (market !== "KOSPI" && market !== "KOSDAQ") reason = "시장은 KOSPI 또는 KOSDAQ만 지원합니다.";
    else if (!date) reason = "상장일이 유효하지 않습니다.";
    else if (competition === null) reason = "기관 경쟁률이 유효하지 않습니다.";
    else if (lockup === null) reason = "의무보유확약 비율은 0에서 100 사이여야 합니다.";
    else if (seen.has(identity)) reason = "같은 종목, 시장, 상장일의 행이 이미 있습니다.";

    if (reason) {
      rejected.push({ line, reason });
      continue;
    }
    accepted.push({ name, market, date, competition, lockup });
    seen.add(identity);
  }
  return { accepted, rejected };
}

function summarize(rows) {
  if (!rows.length) return { count: 0, median: null, average: null };
  const values = rows.map((row) => row.competition).sort((a, b) => a - b);
  const midpoint = (values.length - 1) / 2;
  return {
    count: rows.length,
    median: values[Math.floor(midpoint)] / 2 + values[Math.ceil(midpoint)] / 2,
    average: rows.reduce((sum, row) => sum + row.lockup, 0) / rows.length,
  };
}

function startDashboard() {
  const get = (id) => document.getElementById(id);
  const status = get("status");
  const market = get("market");
  const sort = get("sort");
  const file = get("csv-input");
  const stocks = get("stocks");
  const format = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 1 });
  let rows = [];
  let loadVersion = 0;

  function render() {
    const comparators = {
      competition: (a, b) => b.competition - a.competition,
      lockup: (a, b) => b.lockup - a.lockup,
      date: (a, b) => b.date.localeCompare(a.date),
    };
    const visible = rows.filter((row) => !market.value || row.market === market.value).sort(comparators[sort.value]);
    const { count, median, average } = summarize(visible);
    get("count").textContent = `${format.format(count)}개`;
    get("median-competition").textContent = median === null ? "—" : `${format.format(median)}:1`;
    get("average-lockup").textContent = average === null ? "—" : `${format.format(average)}%`;

    stocks.replaceChildren();
    const maxCompetition = visible.reduce((max, row) => Math.max(max, row.competition), 1);
    for (const row of visible) {
      const tr = stocks.insertRow();
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = row.name;
      tr.append(th);
      tr.insertCell().textContent = row.market;
      tr.insertCell().textContent = row.date;
      metricCell(tr, `${format.format(row.competition)}:1`, (row.competition / maxCompetition) * 100);
      metricCell(tr, `${format.format(row.lockup)}%`, row.lockup);
    }
    if (!visible.length) {
      const cell = stocks.insertRow().insertCell();
      cell.colSpan = 5;
      cell.textContent = "표시할 종목이 없습니다.";
    }
  }

  function metricCell(tr, label, percent) {
    const td = tr.insertCell();
    td.className = "metric";
    td.textContent = label;
    const track = document.createElement("div");
    track.setAttribute("aria-hidden", "true");
    const fill = document.createElement("span");
    fill.style.width = `${percent}%`;
    track.append(fill);
    td.append(track);
  }

  function load(input, label) {
    const { accepted, rejected } = normalizeCsv(input);
    rows = accepted;
    market.replaceChildren(new Option("전체", ""), new Option("KOSPI"), new Option("KOSDAQ"));
    status.textContent = `${label} / 유효 ${accepted.length}행 / 제외 ${rejected.length}행`;
    status.removeAttribute("data-error");
    get("rejected").hidden = rejected.length === 0;
    get("rejected-summary").textContent = `제외 사유 ${rejected.length}건`;
    const reasons = rejected.map(({ line, reason }) => {
      const item = document.createElement("li");
      item.textContent = `${line}행 ${reason}`;
      return item;
    });
    get("rejected-rows").replaceChildren(...reasons);
    render();
  }

  file.addEventListener("change", async () => {
    const selected = file.files[0];
    if (!selected) return;
    file.value = "";
    const version = ++loadVersion;
    try {
      const input = await selected.text();
      if (version === loadVersion) load(input, "가져온 데이터");
    } catch (error) {
      if (version !== loadVersion) return;
      status.textContent = `${error.message} 이전 데이터가 표시됩니다.`;
      status.setAttribute("data-error", "");
    }
  });

  get("download-sample").addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob(["\ufeff", SAMPLE], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "synthetic-ipo-sample.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  });
  get("reset-sample").addEventListener("click", () => {
    loadVersion++;
    load(SAMPLE, "합성 데이터");
  });
  market.addEventListener("change", render);
  sort.addEventListener("change", render);
  load(SAMPLE, "합성 데이터");
}

if (typeof document !== "undefined") startDashboard();
if (typeof module !== "undefined") module.exports = { normalizeCsv, summarize, SAMPLE };

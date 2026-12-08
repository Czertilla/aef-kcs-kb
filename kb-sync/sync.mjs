// Синхронизация задачи GitHub (шаблон KCS) со страницей BookStack.
// opened / reopened / edited / labeled – создать или обновить страницу (статус «Черновик»);
// closed как выполненная – «Проверено», как не запланированная или дубликат – «Архив».
// Страница находится по тегу github_issue = номер задачи, поэтому повторные события не создают дублей.
import { readFileSync, appendFileSync } from "node:fs";
import { marked } from "marked";

const env = (k, def) => {
  const v = process.env[k] ?? def;
  if (v === undefined || v === "") throw new Error(`не задана переменная ${k}`);
  return v;
};
const BASE = env("BOOKSTACK_URL").replace(/\/+$/, "");
const AUTH = `Token ${env("BOOKSTACK_API_ID")}:${env("BOOKSTACK_API_SECRET")}`;
const DEFAULT_BOOK = Number(env("BOOKSTACK_BOOK_ID"));
const BOOKS = JSON.parse(readFileSync(new URL("./books.json", import.meta.url), "utf8"));

const event = JSON.parse(readFileSync(env("GITHUB_EVENT_PATH"), "utf8"));
const issue = event.issue;
const action = process.env.GITHUB_EVENT_ACTION || event.action;

// ---------------------------------------------------------------- статус KCS по состоянию задачи
export function kcsState(iss) {
  if (iss.state === "closed") {
    if (iss.state_reason === "not_planned") return { tag: "Архив", note: "Задача закрыта как не запланированная: статья в архиве." };
    if (iss.state_reason === "duplicate") return { tag: "Архив", note: "Задача закрыта как дубликат: статья в архиве, действует основная статья." };
    return { tag: "Проверено", note: "Задача закрыта: решение проверено и статья подтверждена (KCS: Validated)." };
  }
  return { tag: "Черновик", note: "Задача открыта: решение ещё проверяется (KCS: Work in Progress)." };
}

// ---------------------------------------------------------------- разбор тела задачи
export function sections(body) {
  const clean = (body || "").replace(/<!--[\s\S]*?-->/g, "").replace(/\r\n/g, "\n");
  const out = {};
  let cur = "_";
  for (const line of clean.split("\n")) {
    if (/^\s*(\d+\.|[-*])\s*$/.test(line)) continue; // пустые пункты шаблона
    const m = line.match(/^##\s+(.+?)\s*$/);
    if (m) { cur = m[1].toLowerCase(); out[cur] = []; continue; }
    (out[cur] ??= []).push(line);
  }
  for (const k of Object.keys(out)) out[k] = out[k].join("\n").trim();
  return out;
}

export function userTags(s) {
  return (s["метки"] || "")
    .split(/[,;\n]/).map((t) => t.replace(/^[-*#\s]+/, "").trim()).filter(Boolean).slice(0, 15);
}

export function bookFor(labels) {
  for (const l of labels) if (BOOKS.labels[l] !== undefined) return BOOKS.labels[l];
  return DEFAULT_BOOK;
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function render(iss) {
  const st = kcsState(iss);
  const s = sections(iss.body);
  const order = ["проблема", "причина", "решение", "ссылки"];
  let html = `<table><tbody>
<tr><td><strong>Статус KCS</strong></td><td>${esc(st.tag)}</td></tr>
<tr><td><strong>Задача GitHub</strong></td><td><a href="${esc(iss.html_url)}">#${iss.number} ${esc(iss.title)}</a></td></tr>
<tr><td><strong>Автор</strong></td><td>${esc(iss.user?.login ?? "")}</td></tr>
<tr><td><strong>Обновлено</strong></td><td>${esc(iss.updated_at)}</td></tr>
</tbody></table>
<blockquote><p>${esc(st.note)}</p></blockquote>\n`;
  for (const k of order) {
    const title = k[0].toUpperCase() + k.slice(1);
    let md = s[k] || "_не заполнено_";
    if (k === "ссылки") md = `${md}\n- Задача: ${iss.html_url}`.replace(/^-\s*$/gm, "").trim();
    html += `<h2>${title}</h2>\n${marked.parse(md)}\n`;
  }
  // разделы, которых нет в шаблоне, не теряются
  for (const [k, v] of Object.entries(s)) {
    if (k !== "_" && k !== "метки" && !order.includes(k) && v) html += `<h2>${esc(k)}</h2>\n${marked.parse(v)}\n`;
  }
  return html;
}

export function tags(iss) {
  const labels = (iss.labels || []).map((l) => l.name);
  return [
    { name: "github_issue", value: String(iss.number) },
    { name: "Статус KCS", value: kcsState(iss).tag },
    ...labels.map((l) => ({ name: "Метка GitHub", value: l })),
    ...userTags(sections(iss.body)).map((t) => ({ name: t })),
  ];
}

// ---------------------------------------------------------------- API BookStack
async function api(method, path, body) {
  const res = await fetch(`${BASE}/api/${path}`, {
    method,
    headers: {
      Authorization: AUTH,
      "Content-Type": "application/json",
      Accept: "application/json",
      "bypass-tunnel-reminder": "kcs-sync", // localtunnel: без страницы-предупреждения
      "User-Agent": "aef-kcs-sync",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} /api/${path}: HTTP ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

async function findPage(number) {
  const q = encodeURIComponent(`[github_issue=${number}] {type:page}`);
  const r = await api("GET", `search?query=${q}&count=5`);
  const hit = (r.data || []).find((x) => x.type === "page");
  return hit ? hit.id : null;
}

async function main() {
  const labels = (issue.labels || []).map((l) => l.name);
  const payload = {
    name: issue.title.replace(/^\[KCS\]\s*/i, "").slice(0, 255) || `Задача #${issue.number}`,
    html: render(issue),
    tags: tags(issue),
    book_id: bookFor(labels),
  };
  const id = await findPage(issue.number);
  const page = id ? await api("PUT", `pages/${id}`, payload) : await api("POST", "pages", payload);
  const verb = id ? "обновлена" : "создана";
  const url = `${BASE}/link/${page.id}`;
  console.log(`Событие ${action}: страница ${verb} – id ${page.id}, книга ${page.book_id}, статус ${kcsState(issue).tag}`);
  console.log(url);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `### Статья KCS ${verb}\n\n| Поле | Значение |\n|---|---|\n| Событие | ${action} |\n| Страница | ${page.id} |\n` +
      `| Книга | ${page.book_id} |\n| Статус KCS | ${kcsState(issue).tag} |\n`);
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop())) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}

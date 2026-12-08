// Модульные тесты разбора задачи: node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "kcs-"));
const ev = join(dir, "event.json");
writeFileSync(ev, JSON.stringify({ action: "opened", issue: { number: 1, title: "t", labels: [], state: "open" } }));
Object.assign(process.env, {
  BOOKSTACK_URL: "http://example.invalid", BOOKSTACK_API_ID: "id", BOOKSTACK_API_SECRET: "secret",
  BOOKSTACK_BOOK_ID: "1", GITHUB_EVENT_PATH: ev,
});
const m = await import("../sync.mjs");

const BODY = `## Проблема
<!-- подсказка шаблона -->
ruff B008 на Depends()

## Причина
вызов в значении по умолчанию

## Решение
1. extend-immutable-calls

## Ссылки
-

## Метки
<!-- пример -->
ruff, B008; fastapi
`;

test("разделы шаблона без комментариев", () => {
  const s = m.sections(BODY);
  assert.equal(s["проблема"], "ruff B008 на Depends()");
  assert.equal(s["решение"], "1. extend-immutable-calls");
});

test("метки из раздела «Метки»", () => {
  assert.deepEqual(m.userTags(m.sections(BODY)), ["ruff", "B008", "fastapi"]);
});

test("статус KCS по состоянию задачи", () => {
  assert.equal(m.kcsState({ state: "open" }).tag, "Черновик");
  assert.equal(m.kcsState({ state: "closed", state_reason: "completed" }).tag, "Проверено");
  assert.equal(m.kcsState({ state: "closed", state_reason: "not_planned" }).tag, "Архив");
  assert.equal(m.kcsState({ state: "closed", state_reason: "duplicate" }).tag, "Архив");
});

test("книга по метке", () => {
  assert.equal(m.bookFor(["kcs", "уязвимость"]), 2);
  assert.equal(m.bookFor(["kcs"]), 1);
});

test("HTML: ссылка на задачу, экранирование заголовка, все разделы", () => {
  const html = m.render({ number: 7, title: "<b>x</b>", html_url: "https://github.com/o/r/issues/7",
    body: BODY, state: "open", user: { login: "u" }, updated_at: "2026-12-08T00:00:00Z" });
  assert.match(html, /href="https:\/\/github.com\/o\/r\/issues\/7"/);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  for (const h of ["Проблема", "Причина", "Решение", "Ссылки"]) assert.match(html, new RegExp(`<h2>${h}</h2>`));
  assert.doesNotMatch(html, /подсказка шаблона/);
});

test("пустые пункты шаблона отбрасываются", () => {
  const s = m.sections("## Решение\n1. \n2. \n3. \n## Ссылки\n- \n");
  assert.equal(s["решение"], "");
  assert.equal(s["ссылки"], "");
});

test("теги: номер задачи и статус", () => {
  const t = m.tags({ number: 7, body: BODY, state: "open", labels: [{ name: "kcs" }] });
  assert.deepEqual(t.slice(0, 2), [{ name: "github_issue", value: "7" }, { name: "Статус KCS", value: "Черновик" }]);
});

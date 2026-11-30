// auto: beyne giden prompt'u kurar ve beynin cevabını ayrıştırır.
// Beyin yalnızca karar verir: cevabı tek bir json bloğudur, dosyaları ve planı orkestra yazar.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPlan, readyTasks, specCriterionTexts, verifyList } from './plan.mjs';

const FENCE = '```';

// Aşamaya özel talimatlar (SKILL.md'deki spec driven kuralların o aşamaya düşen kısmı).
const STAGE_RULES = {
  requirements: [
    'Bu aşamada `docs/spec/requirements.md` gereksinim belgesini hazırlıyorsun. Belge kullanıcıya gösterilecek ve onaylanmadan sonraki aşamaya geçilmeyecek.',
    '- Hedef tek cümleyse eksik her şeyi tahmin etme: kim kullanacak ve ne için, olmazsa olmaz özellikler, olsa iyi olanlar, kapsam dışı olanlar, görünüş ve his, hangi cihazlar, kullanıcı adı/şifre gibi kurallar. Eksik bilgi varsa belgeyi yazmak yerine `ask_user` ile en fazla 4 kısa, numaralı soru sor.',
    '- Belge: kullanıcı hikâyeleri ("… olarak … isterim, böylece …") ve her biri için **numaralı kabul ölçütleri**. Her ölçüt kendi satırında, satır başında kimliğiyle yazılır: `G-2.3: Kullanıcı adı kurala uymuyorsa alanın altında neyin yanlış olduğu yazar`.',
    '- Ölçütler kullanıcının gözünden ve gözlemlenebilir olmalı ("hızlı olmalı" değil, "liste 1 sn içinde görünür"). Yanlış girdi, boş durum, bağlantı/sunucu hatası, uzun metin, Türkçe karakter gibi kenar durumlarını da ölçüt olarak yaz. Kapsam dışını açıkça yaz.',
    '- Belgeyi hazırsan `write_spec` ile (aşama `requirements`) tam içeriğini ver.',
  ].join('\n'),
  design: [
    'Bu aşamada `docs/spec/design.md` tasarım belgesini hazırlıyorsun; onaylı gereksinimler aşağıda. Belge kullanıcıya gösterilecek ve onaylanmadan sonraki aşamaya geçilmeyecek.',
    '- Ekran akışları ve **her ekranın taslağı**: sözlü tarif yetmez, metin tabanlı (ASCII/markdown) bir taslak çiz. Her ekranın boş, yükleniyor, hata ve dolu hâlini, mobil görünümü, ekrandaki metinleri ve hata mesajlarının tam metnini yaz.',
    '- Görsel dil: renkler, yazı tipi, boşluklar.',
    '- Teknik tasarım: veri modeli, modül/API arayüzleri, hata durumları, teknik seçimler ve gerekçeleri. **Her kararın hangi kabul ölçütüne (G-x.y) hizmet ettiğini belirt**; hiçbir ölçüt tasarımsız kalmasın.',
    '- Tasarımı etkileyen bir bilgi eksikse belgeyi yazmak yerine `ask_user` ile kısa sorular sor. Belgeyi hazırsan `write_spec` ile (aşama `design`) tam içeriğini ver.',
  ].join('\n'),
  tasks: [
    'Bu aşamada işi görevlere bölüyorsun; onaylı gereksinim ve tasarım aşağıda. Bir `write_spec` ile (aşama `tasks`) `docs/spec/tasks.md` görev belgesini ve her görev için bir `plan_add` eylemi ver; ikisi aynı cevapta olmalı. Belge kullanıcıya gösterilecek ve onaylanmadan uygulamaya geçilmeyecek.',
    '- Görevleri **dikey dilimler** halinde böl: her görev bir kullanıcı hikâyesini uçtan uca bitirir ("kayıt olma", "notlarda arama"), modüllere göre değil ("store", "sunucu", "arayüz").',
    '- Her görev karşıladığı kabul ölçütlerinin kimliklerini `criteria` listesinde taşır. **Gereksinimdeki her ölçüt en az bir görevde olmalı**; kapsanmayan ölçüt kalırsa cevap kabul edilmez.',
    '- Bağımlılıkları `depends` ile yaz: aynı cevaptaki önceki `plan_add` eylemlerinin sıra numaraları (1 tabanlı; görev kimliklerini orkestra verir). `worker` isteğe bağlıdır; yazarsan aşağıdaki işçilerden biri olmalı.',
    '- `tasks.md`: her görevin başlığı, karşıladığı ölçütler, ilgili tasarım bölümü ve bağımlılığı; kullanıcı okuyup onaylayacak.',
  ].join('\n'),
  execute: [
    'Bu aşamada onaylı plandaki görevleri uygulatıp bitiriyorsun. Orkestra işi senin kararlarına göre yürütür; sen dosya yazmaz, komut çalıştırmazsın.',
    '- Hazır görevleri sırayla işçiye ver (`dispatch`): bir adımda en fazla bir dispatch, cevabın son eylemi. Orkestra işçiyi yazma modunda kendi dalında çalıştırır ve görevin ölçütlerinin tam metnini, spec yollarını ve "önce test yaz" kuralını isteminin önüne kendisi ekler; sen yalnızca işin ne olduğunu ve dokunulacak dosyaları yaz. Görev başına en fazla 3 deneme.',
    '- İşçi bitince görev `review` olur; işçinin raporu kanıt değildir. `review` görevin dalını `merge` ile çalışma dalına birleştirt: orkestra `git merge --no-ff` yapar (çakışırsa geri alıp durur), temiz birleşmede kullanıcının test komutunu çalıştırır ve sonucu (çıkış kodu, son satırlar) sonraki istemde sana gösterir. Bir adımda en fazla bir `dispatch` ya da `merge` verilir; ikisi de cevabın son eylemidir. Test kırmızıysa birleşme geri alınmaz: düzeltmeyi yeni bir `dispatch` ile ver. Birleşmiş görevi `verify_result` ile doğrula: görevin **her** ölçütü için sonuç ver; ölçütü testle kanıtladıysan `kind: "test"` (yalnızca dal birleşmiş ve birleşmeden sonraki test yeşilse kabul edilir), tarayıcıda/ekranda kullanıcının görmesi gereken ölçütü `kind: "user"` işaretle (görev `done` olmaz, kullanıcının `auto confirm` ya da `auto reject` demesini bekler; `how` alanında ne yapıp neye bakacağını yaz). Başarısız ölçüt varsa `rework` (yeniden yapılacak) ya da `failed` ver; gerekçe `evidence` alanında olur.',
    '- Başarısız ya da zaman aşımına düşen görev için dalı incele; aynı işçiye devam (`continue`: önceki çalışma kimliği) ya da başka işçi ver. Çözemediğini `plan_set` ile `blocked` yap ve kullanıcıya sor.',
    '- `done` yalnızca planda hiç bitmemiş görev kalmadığında geçerlidir; görevleri sen `done` yapamazsın (yalnızca doğrulama ya da kullanıcı onayıyla bitirilir).',
  ].join('\n'),
};

const WRITE_SPEC = (stage) => `\`{ "type": "write_spec", "stage": "${stage}" }\` — belgeyi yazar ve kullanıcı onayını bekler. Belgenin tam markdown içeriğini JSON'a değil, cevabında json bloğundan ÖNCE gelen ayrı bir ${FENCE}\`markdown bloğuna yaz: açılış çiti dört ters tırnak + \`markdown\`, kapanış çiti dört ters tırnaktır (belge içindeki taslak/kod blokları üç ters tırnakla kalır).`;
const ASK_USER = '`{ "type": "ask_user", "question": "<numaralı kısa sorular>" }` — kullanıcıya sorar ve cevabını bekler. Tek başına gelmeli, başka eylemle birlikte verilmez.';
const PLAN_ADD = '`{ "type": "plan_add", "title": "<görev>", "criteria": ["G-1.1", "G-1.2"], "depends": [1], "worker": "<işçi>", "note": "<not>" }` — plana görev ekler (`depends`, `worker`, `note` isteğe bağlı).';
const PLAN_SET = '`{ "type": "plan_set", "task": "t1", "status": "blocked", "note": "<neden>" }` — görevi `todo`/`failed`/`blocked` yapar ve/veya not ekler (`status` ya da `note` en az biri). `done` yapılamaz.';
const DISPATCH = '`{ "type": "dispatch", "task": "t1", "worker": "<işçi>", "prompt": "<işin ne olduğu, dokunulacak dosyalar>", "continue": "<önceki çalışma kimliği>" }` — hazır görevi işçiye verir (`continue` isteğe bağlı: aynı işçinin önceki çalışmasını sürdürür). Cevabın son eylemi olmalı.';
const MERGE = '`{ "type": "merge", "task": "t1" }` — `review` durumundaki görevin işçi dalını çalışma dalına birleştirir ve test komutunu çalıştırır (dal silinmez). Cevabın son eylemi olmalı.';
const VERIFY = '`{ "type": "verify_result", "task": "t1", "decision": "done", "results": [{ "criterion": "G-1.1", "kind": "test", "status": "pass", "evidence": "<hangi test, ne gördün>" }], "how": "<user ölçüt için kullanıcıya talimat>" }` — `review` görevi doğrular (`decision`: `done`|`rework`|`failed`; `kind`: `test`|`user`; `status`: `pass`|`fail`). Görevin tüm ölçütleri `results`ta olmalı. Cevabın son eylemi olmalı.';
const DONE = '`{ "type": "done", "summary": "<özet>" }` — yalnızca tüm görevler bitince; kullanıcının kabulünü ister. Tek başına gelmeli.';
const PROBE = '`{ "type": "probe", "task": "t1", "checks": [{ "path": "/", "contains": "Renk değiştir" }, { "path": "/yok", "status": 404 }] }` — birleşmiş `review` görevi için kullanıcının verdiği sunucuyu başlatır, her `path`\'e GET atar (durum kodu + gövde; `status` beklenen HTTP kodudur, verilmezse 400 altı geçer; `contains` verirsen metni arar; en çok 10 kontrol) ve sunucuyu kapatır. Tarayıcı ve JavaScript yoktur: yalnızca HTTP yanıtı görülür, tıklama/görünüm gibi ölçütler `user` kalır. Geçen kontrolü `verify_result`\'ta `kind: "probe"` ile kanıt göster. Cevabın son eylemi olmalı.';
const actionsFor = (stage, state = null) => {
  const parallel = state?.parallel ?? 1;
  const dispatch = parallel > 1 ? `${DISPATCH} Bu projede bir cevapta en çok ${parallel} dispatch verebilirsin: bağımsız (birbirine bağlı olmayan) hazır görevleri FARKLI işçilere ver (aynı işçiden iki dispatch olmaz) ve aynı anda verdiğin görevlerin farklı dosyalara dokunduğundan emin ol (çakışma birleştirmede çıkar). Birden çok dispatch birlikte cevabın son eylemleridir.` : DISPATCH;
  if (stage === 'execute') return [ASK_USER, PLAN_SET, dispatch, MERGE, ...(state?.serveCmd && state?.serveUrl ? [PROBE] : []), VERIFY, DONE];
  if (stage === 'tasks') return [WRITE_SPEC(stage), PLAN_ADD];
  return ['requirements', 'design'].includes(stage) ? [WRITE_SPEC(stage), ASK_USER] : [];
};

// Önceki aşamaların onaylı belgeleri: sonraki aşamanın bağlamıdır.
const CONTEXT_DOCS = {
  design: [['requirements', 'Onaylı gereksinim belgesi']],
  tasks: [['requirements', 'Onaylı gereksinim belgesi'], ['design', 'Onaylı tasarım belgesi']],
};

const readIfExists = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

// execute aşamasının bağlamı: plan, hazır/doğrulanacak görevler, son test, işçiler ve son kararlar.
function executeContext(state, { dir, workers }) {
  const plan = readPlan(dir);
  const attempts = state.execute?.attempts ?? {};
  const lines = plan.tasks.map((t) => [
    `${t.id} [${t.status}] ${t.title}`,
    `ölçüt: ${(t.criteria ?? []).join(', ') || '—'}`,
    `bağımlı: ${t.depends.join(', ') || '—'}`,
    `işçi: ${t.worker ?? '—'}`,
    `deneme: ${attempts[t.id] ?? 0}`,
    t.branch ? `dal: ${t.branch}` : null,
    t.notes?.length ? `son not: ${t.notes.at(-1).slice(0, 300)}` : null,
  ].filter(Boolean).join(' · '));
  const parts = [`## Plan (çalışma dalı: ${state.execute?.workBranch ?? '?'})
${lines.join('\n') || '(görev yok)'}`];
  parts.push(`Hazır görevler: ${readyTasks(plan).map((t) => t.id).join(', ') || 'yok'}`);
  const texts = specCriterionTexts(dir);
  const review = verifyList(plan, texts);
  if (review.length) {
    parts.push(`## Doğrulanacak görevler
${review.map((t) => `${t.id} ${t.title}
${t.criteria.map((c) => `  [ ] ${c.id}: ${c.text ?? '(spec metni yok)'}`).join('\n')}`).join('\n')}`);
  }
  const lasts = state.execute?.lastRuns?.length ? state.execute.lastRuns : [state.execute?.lastRun].filter(Boolean);
  for (const last of lasts) {
    parts.push(`## Son işçi raporu (${last.task} · ${last.worker} · ${last.statusText}${last.branch ? ` · dal: ${last.branch}` : ''})
${last.report || '(rapor yok)'}`);
  }
  const tests = state.execute?.tests;
  if (tests) parts.push(`## Son test sonucu (${tests.afterMerge} birleşmesinden sonra · çıkış ${tests.exit} · ${tests.at})
${tests.tail}`);
  const pr = state.execute?.probe;
  if (pr) {
    parts.push(`## Son probe sonucu (${pr.task} · ${pr.url} · ${pr.at})
${pr.error ?? pr.results.map((r) => `${r.path} → ${r.status ?? 'istek hatası'}${r.contains ? ` · "${r.contains}" ${r.found ? 'bulundu' : 'YOK'}` : ''} · ${r.pass ? 'GEÇTİ' : 'GEÇMEDİ'}\n${String(r.excerpt).slice(0, 400)}`).join('\n')}`);
  }
  if (!tests && state.testCmd === '') parts.push('## Test\nTest komutu yok (testsiz proje): ölçütler testle kanıtlanamaz.');
  parts.push(`## Spec belgeleri
docs/spec/requirements.md, docs/spec/design.md, docs/spec/tasks.md (orkestra okur; sen yalnızca karar verirsin)`);
  if (workers?.length) parts.push(`## Görev verebileceğin (yazabilen) işçi kimlikleri
${workers.join(', ')}`);
  if (state.log?.length) parts.push(`## Son kararlar
${state.log.slice(-10).map((e) => `- [${e.stage}] ${e.summary}`).join('\n')}`);
  return parts.join('\n\n');
}

// error: önceki cevabın neden kabul edilmediği (tek düzeltme adımı için).
export function buildPrompt(state, { dir, error = null, workers = null } = {}) {
  const stage = state.stage;
  const parts = [
    'Sen bir yazılım projesinin **beyni**sin: planlarsın ve karar verirsin. Dosya yazma, komut çalıştırma ya da araç kullanma; yalnızca aşağıdaki biçimde karar bildir. Dosyaları ve planı orkestra yazar.',
    `## Hedef\n${state.goal}`,
    `## Aşama: ${stage}\n${STAGE_RULES[stage] ?? ''}`,
  ];
  for (const [doc, title] of CONTEXT_DOCS[stage] ?? []) {
    const text = dir && readIfExists(join(dir, 'docs', 'spec', `${doc}.md`));
    if (text) parts.push(`## ${title}\n${text}`);
  }
  if (stage === 'tasks' && workers?.length) parts.push(`## Kullanabileceğin işçi kimlikleri\n${workers.join(', ')}`);
  if (stage === 'execute') parts.push(executeContext(state, { dir, workers }));
  const current = stage !== 'execute' && dir && readIfExists(join(dir, 'docs', 'spec', `${stage}.md`));
  if (current) parts.push(`## Mevcut ${stage}.md (gerekiyorsa bunu düzelt)\n${current}`);
  if (state.pending?.revise) parts.push(`## Kullanıcının düzeltme notu\n${state.pending.revise}`);
  if (state.qa?.length) {
    parts.push(`## Şimdiye kadarki görüşme\n${state.qa.map((e) => `Soru: ${e.q}\nCevap: ${e.a ?? '(henüz cevaplanmadı)'}`).join('\n\n')}`);
  }
  if (error) parts.push(`## Önceki cevabın kabul edilmedi\nNedeni: ${error}\nAynı hatayı yapmadan, geçerli bir cevap ver.`);
  parts.push([
    '## Cevap biçimi',
    `Cevabının sonuna **tek bir** ${FENCE}json bloğu koy (başka json bloğu koyma):`,
    `${FENCE}json\n{ "summary": "bu adımda ne yaptığının tek cümlelik özeti", "actions": [ ... ] }\n${FENCE}`,
    'Bu aşamada izinli eylemler:',
    ...actionsFor(stage, state).map((a) => `- ${a}`),
  ].join('\n'));
  return parts.join('\n\n');
}

// Belge bloğu: 4+ ters tırnaklı ```markdown çiti, aynı uzunlukta çitle kapanır (içteki ``` blokları bozulmaz).
const MARKDOWN_BLOCK = /^(`{4,})markdown[ \t]*\r?\n([\s\S]*?)^\1[ \t]*$/gm;

// Beynin cevabındaki SON json bloğunu okur: { summary, actions }. Biçim bozuksa açık nedenle hata verir.
// write_spec'te content yoksa belge, cevaptaki son markdown bloğundan gelir; ikisi de varsa blok kazanır.
export function parseBrainReply(rawText) {
  const raw = String(rawText ?? '');
  const docs = [...raw.matchAll(MARKDOWN_BLOCK)].map((m) => m[2]);
  const text = raw.replace(MARKDOWN_BLOCK, '');
  // Kapanış çiti kendi satırında aranır: JSON dizesindeki satır içi ``` (örn. dispatch prompt'unda ```js) bloğu kapatmaz.
  let blocks = [...text.matchAll(/```json[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm)];
  if (!blocks.length) blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/g)];
  if (!blocks.length) throw new Error('cevapta json bloğu yok (cevabın sonuna ```json ... ``` bloğu koy)');
  let data;
  try { data = JSON.parse(blocks.at(-1)[1]); } catch (err) { throw new Error(`json bloğu geçerli JSON değil: ${err.message}`); }
  if (!data || typeof data !== 'object' || !Array.isArray(data.actions)) throw new Error('json bloğunda "actions" listesi yok');
  for (const a of data.actions) {
    if (!a || typeof a !== 'object' || typeof a.type !== 'string') throw new Error('her eylemin "type" alanı olmalı');
  }
  if (docs.length) for (const a of data.actions) if (a.type === 'write_spec') a.content = docs.at(-1);
  return { summary: typeof data.summary === 'string' ? data.summary.trim() : '', actions: data.actions };
}

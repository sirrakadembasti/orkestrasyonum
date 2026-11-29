// auto: beyne giden prompt'u kurar ve beynin cevabını ayrıştırır.
// Beyin yalnızca karar verir: cevabı tek bir json bloğudur, dosyaları ve planı orkestra yazar.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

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
};

const WRITE_SPEC = (stage) => `\`{ "type": "write_spec", "stage": "${stage}" }\` — belgeyi yazar ve kullanıcı onayını bekler. Belgenin tam markdown içeriğini JSON'a değil, cevabında json bloğundan ÖNCE gelen ayrı bir ${FENCE}\`markdown bloğuna yaz: açılış çiti dört ters tırnak + \`markdown\`, kapanış çiti dört ters tırnaktır (belge içindeki taslak/kod blokları üç ters tırnakla kalır).`;
const ASK_USER = '`{ "type": "ask_user", "question": "<numaralı kısa sorular>" }` — kullanıcıya sorar ve cevabını bekler. Tek başına gelmeli, başka eylemle birlikte verilmez.';
const PLAN_ADD = '`{ "type": "plan_add", "title": "<görev>", "criteria": ["G-1.1", "G-1.2"], "depends": [1], "worker": "<işçi>", "note": "<not>" }` — plana görev ekler (`depends`, `worker`, `note` isteğe bağlı).';
const actionsFor = (stage) => {
  if (stage === 'tasks') return [WRITE_SPEC(stage), PLAN_ADD];
  return ['requirements', 'design'].includes(stage) ? [WRITE_SPEC(stage), ASK_USER] : [];
};

// Önceki aşamaların onaylı belgeleri: sonraki aşamanın bağlamıdır.
const CONTEXT_DOCS = {
  design: [['requirements', 'Onaylı gereksinim belgesi']],
  tasks: [['requirements', 'Onaylı gereksinim belgesi'], ['design', 'Onaylı tasarım belgesi']],
};

const readIfExists = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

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
  const current = dir && readIfExists(join(dir, 'docs', 'spec', `${stage}.md`));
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
    ...actionsFor(stage).map((a) => `- ${a}`),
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
  const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/g)];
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

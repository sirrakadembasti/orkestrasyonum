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
};

const ACTIONS = {
  requirements: [
    '`{ "type": "write_spec", "stage": "requirements", "content": "<belgenin tam markdown içeriği>" }` — belgeyi yazar ve kullanıcı onayını bekler.',
    '`{ "type": "ask_user", "question": "<numaralı kısa sorular>" }` — kullanıcıya sorar ve cevabını bekler. Tek başına gelmeli, başka eylemle birlikte verilmez.',
  ],
};

const readIfExists = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

// error: önceki cevabın neden kabul edilmediği (tek düzeltme adımı için).
export function buildPrompt(state, { dir, error = null } = {}) {
  const stage = state.stage;
  const parts = [
    'Sen bir yazılım projesinin **beyni**sin: planlarsın ve karar verirsin. Dosya yazma, komut çalıştırma ya da araç kullanma; yalnızca aşağıdaki biçimde karar bildir. Dosyaları ve planı orkestra yazar.',
    `## Hedef\n${state.goal}`,
    `## Aşama: ${stage}\n${STAGE_RULES[stage]}`,
  ];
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
    ...ACTIONS[stage].map((a) => `- ${a}`),
  ].join('\n'));
  return parts.join('\n\n');
}

// Beynin cevabındaki SON json bloğunu okur: { summary, actions }. Biçim bozuksa açık nedenle hata verir.
export function parseBrainReply(text) {
  const blocks = [...String(text ?? '').matchAll(/```json\s*([\s\S]*?)```/g)];
  if (!blocks.length) throw new Error('cevapta json bloğu yok (cevabın sonuna ```json ... ``` bloğu koy)');
  let data;
  try { data = JSON.parse(blocks.at(-1)[1]); } catch (err) { throw new Error(`json bloğu geçerli JSON değil: ${err.message}`); }
  if (!data || typeof data !== 'object' || !Array.isArray(data.actions)) throw new Error('json bloğunda "actions" listesi yok');
  for (const a of data.actions) {
    if (!a || typeof a !== 'object' || typeof a.type !== 'string') throw new Error('her eylemin "type" alanı olmalı');
  }
  return { summary: typeof data.summary === 'string' ? data.summary.trim() : '', actions: data.actions };
}

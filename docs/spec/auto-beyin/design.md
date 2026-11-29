# `auto` — Faz 1 tasarımı (spec aşamaları)

Durum: **onaylandı** (2026-11-27, kullanıcı). Gereksinimler: [requirements.md](requirements.md). Faz 2 (uygulama/doğrulama) ayrı tasarlanır.

## Dosyalar
- `orkestra/src/auto.mjs`: durum (`brain.json`), kilit, eylem doğrulama ve uygulama, döngü.
- `orkestra/src/brain-prompt.mjs`: her adımın prompt'u ve beyin cevabının ayrıştırılması.
- `orkestra/bin/orkestra.mjs`: `auto start|run|status|approve|revise|answer`.
- Yeniden kullanılanlar: `runWorker`, `plan.mjs` (`addTask`, `criteriaCoverage`, `specCriterionTexts`), `resolveProjectDir`.

## Durum dosyası `<proje>/.orkestra/brain.json`
```json
{ "version": 1, "goal": "...", "brain": { "worker": "claude", "need": "derin" },
  "stage": "requirements", "waiting": null,
  "approvals": { "requirements": { "at": "...", "note": null } },
  "pending": { "revise": null },
  "qa": [ { "q": "Kim kullanacak?", "a": "Öğrenciler" } ],
  "specs": { "requirements": { "at": "..." } },
  "steps": 0, "maxSteps": 40,
  "log": [ { "at": "...", "stage": "...", "run": "<çalışma kimliği>", "summary": "...", "actions": ["write_spec"] } ] }
```
`waiting`: `null` | `{type:"approval", stage}` | `{type:"answer", question}` | `{type:"error", message}`.
`qa`: beynin soruları ve kullanıcının cevapları (`auto answer` son cevapsız soruya yazar; her sonraki prompt'a girer). `specs`: auto'nun yazdığı belgeler; bir spec dosyası zaten varsa ve `specs`'te yoksa kullanıcıya ait sayılır, ezilmez ve `auto run` hata ile durur. (T2'de eklendi; ilk tasarımdaki `pending.answer` yerine `qa` kullanılır.)
Yazma atomik (geçici dosya + yeniden adlandırma). Beyin işçisinin varsayılan ihtiyacı `derin`; `auto start --need` ile değişir.

## Bir adım
1. Orkestra prompt'u kurar: aşamaya özel talimat (SKILL.md'deki spec driven kuralların o aşamaya düşen kısmı), hedef, önceki onaylı belgeler, varsa kullanıcı cevabı/düzeltme notu, plan ve karar günlüğü özeti, **cevap biçimi** (tek bir ` ```json ` bloğu: `{ "summary": "...", "actions": [ ... ] }`).
2. Beyin işçisi `write:false` ile çağrılır (`runWorker`, çalışma kaydı `runs`'a düşer). Çıktıdaki **son** ` ```json ` bloğu okunur.
3. Eylemler aşamaya göre doğrulanır ve uygulanır:

| Aşama | İzinli eylemler | Ek kontrol |
|---|---|---|
| requirements | `write_spec`(requirements), `ask_user` | Belgede en az bir `G-x.y:` ölçütü |
| design | `write_spec`(design), `ask_user` | — |
| tasks | `write_spec`(tasks), `plan_add` | Her görevin ölçütleri spec'te var; kapsanmayan ölçüt kalmaz |

4. `ask_user` tek başına gelmeli; `waiting: answer`. `write_spec` uygulanınca `waiting: approval`. Doğrulama başarısızsa beyne hatayı gösteren **tek** düzeltme adımı yapılır; olmazsa `waiting: error`.
5. Her adım `steps`'i artırır ve `log`a yazılır; `maxSteps` aşılınca `waiting: error`.

`write_spec` yalnızca `docs/spec/<aşama>.md` dosyasına, aşama = mevcut aşama olacak biçimde yazar; başka yol reddedilir. Belgenin metni JSON dizesinde değil, cevaptaki ayrı bir dört ters tırnaklı ````markdown bloğunda gelir (içteki ``` blokları bozulmaz); `content` yoksa blok kullanılır, ikisi de varsa blok kazanır, eski `content` dizesi hâlâ kabul edilir.

## Komutlar
- `auto start --dir P --brain <işçi> [--need hizli|normal|derin] [--max-steps n] -- "<hedef>"`: `brain.json` ve (yoksa) plan oluşturur. İşçi hazır olmalı, projede `auto` olmamalı.
- `auto run --dir P`: kilidi alır, `waiting` boşalana ya da bir bekleme/hata oluşana dek adımları sürdürür; durma nedenini yazar.
- `auto status --dir P [--json]`: aşama, bekleme nedeni, adım sayısı, son kararlar.
- `auto approve <aşama> --dir P [--note]`: yalnızca `waiting: approval` ile eşleşen aşama için; sonraki aşamaya geçirir.
- `auto revise <aşama> --dir P -- "<not>"`: notu `pending.revise`'e yazar, bekleme kalkar. `tasks` aşamasında önceki turda `auto`'nun eklediği ve hâlâ `todo` olan görevler plandan silinir (ikilenmesin).
- `auto answer --dir P -- "<cevap>"`: yalnızca `waiting: answer` iken; `pending.answer`'a yazar.
- Onaylanmış aşamaya geri dönülmez. `tasks` onaylanınca aşama `execute` olur; `auto run` "uygulama döngüsü Faz 2'de; spec ve plan hazır, SKILL.md akışıyla sürdür" der.

## Eşzamanlılık ve güvenlik
- `auto run` süresince `.orkestra/brain.lock` (içinde süreç kimliği; süreç yoksa bayat sayılıp alınır).
- Beyin yalnızca eylem JSON'u döner; dosyayı, planı ve komutları orkestra yazar/çalıştırır. Beyin hiçbir zaman `--write` ile çalıştırılmaz.
- API anahtarlarına dokunulmaz; tam yetki bayrağı yok.

## Test stratejisi
Sahte CLI'a `FAKE_MODE=brain` eklenir: `FAKE_BRAIN_SCRIPT` ile verilen JSON dosyasından sırayla cevap döndürür. Gerçek AI çağrılmadan şunlar test edilir: aşama geçişleri, ölçüt ve kapsama kontrolü, düzeltme adımı, approve/revise/answer, kilit, süreç ölünce devam. Gerçek kullanımda küçük bir hedefle `claude` beyniyle `tasks` onayına kadar denenir.

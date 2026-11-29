# `auto` — Faz 1 görevleri

Durum: **onaylandı** (2026-11-27). İlerleme: **T1 tamam**, **T2 tamam** (gerçek `claude` beyniyle soru–cevap ve `requirements.md` yazımı denendi), **T3 tamam** (gerçek `claude` ile design aşaması ve `revise` denendi), **T4 tamam** (testler 136/136; gerçek `claude` ile 7 görevlik plan, 47/47 ölçüt kapsandı, `revise tasks` görevleri ikilemeden yeniden kurdu), **T5 tamam** (SKILL.md, README, CLAUDE.md ve ACIK-ISLER güncellendi; hedeften onaylı plana + Faz 2 devrine kadar gerçek `claude` beyniyle denendi). **Faz 1 bitti.**

Kaynak: [requirements.md](requirements.md), [design.md](design.md). Görevler dikey dilimlerdir; her biri kırmızı testle başlar.

**Gerçek denemeden bulgu (Faz 2 öncesi karar bekliyor, ACIK-ISLER'de aday):** Beyin uzun bir markdown belgeyi JSON dizesi içinde verince ilk cevap bir kez geçersiz JSON çıktı ("Unterminated string"); tek düzeltme adımı sorunu çözdü. Kırılganlığı azaltmak için `write_spec` içeriğini JSON dizesi yerine ayrı bir ` ```markdown ` bloğundan almak düşünülebilir; **Giderildi (2026-11-29):** `write_spec` içeriği artık ayrı bir ````markdown bloğundan alınır (JSON `content` hâlâ kabul); gerçek `claude` beyniyle requirements ve design ilk denemede, düzeltme adımı olmadan yazıldı.

| Görev | Kapsam | Gereksinim |
|---|---|---|
| T1 | `auto start` + `brain.json` + `auto status` + kilit/atomik yazma + ikinci start'ın reddi | O-1, O-9, O-10 |
| T2 | Beyin prompt'u, cevap ayrıştırma, **requirements** aşaması: `write_spec`, `ask_user`/`auto answer`, ölçüt kontrolü, tek düzeltme adımı, hata/`maxSteps` durması | O-3, O-4, O-6 |
| T3 | **Onay akışı**: `approve`, `revise`, aşama geçişi, **design** aşaması | O-2, O-5 |
| T4 | **tasks** aşaması: `plan_add`, ölçüt kapsama kontrolü, `revise`'te `auto` görevlerinin silinmesi, `execute`'a geçiş mesajı | O-4, O-5 |
| T5 | SKILL.md ve README `auto` bölümü, ACIK-ISLER; gerçek `claude` beyniyle küçük hedefte `tasks` onayına kadar deneme | O-11 |

Sıra: T1 → T2 → T3 → T4 → T5 (her biri öncekine dayanır; paralel yok).

**Bitti ölçütü (her görev):** `npm test` yeşil, SKILL.md/README kodla çelişmez, değişiklik gerçek kullanımda denendi.

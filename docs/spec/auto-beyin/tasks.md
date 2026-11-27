# `auto` — Faz 1 görevleri

Durum: **onaylandı** (2026-11-27). İlerleme: **T1 tamam**, **T2 tamam** (gerçek `claude` beyniyle soru–cevap ve `requirements.md` yazımı denendi), **T3 tamam** (gerçek `claude` ile design aşaması ve `revise` denendi), **T4 tamam** (testler 136/136; gerçek `claude` ile 7 görevlik plan, 47/47 ölçüt kapsandı, `revise tasks` görevleri ikilemeden yeniden kurdu), T5 sırada.

**Gerçek denemeden bulgu (T5'te değerlendirilecek):** Beyin uzun bir markdown belgeyi JSON dizesi içinde verince ilk cevap geçersiz JSON çıktı ("Unterminated string"); tek düzeltme adımı sorunu çözdü. Kırılganlığı azaltmak için `write_spec` içeriğini JSON dizesi yerine ayrı bir ` ```markdown ` bloğundan almak düşünülebilir. Kaynak: [requirements.md](requirements.md), [design.md](design.md). Görevler dikey dilimlerdir; her biri kırmızı testle başlar.

| Görev | Kapsam | Gereksinim |
|---|---|---|
| T1 | `auto start` + `brain.json` + `auto status` + kilit/atomik yazma + ikinci start'ın reddi | O-1, O-9, O-10 |
| T2 | Beyin prompt'u, cevap ayrıştırma, **requirements** aşaması: `write_spec`, `ask_user`/`auto answer`, ölçüt kontrolü, tek düzeltme adımı, hata/`maxSteps` durması | O-3, O-4, O-6 |
| T3 | **Onay akışı**: `approve`, `revise`, aşama geçişi, **design** aşaması | O-2, O-5 |
| T4 | **tasks** aşaması: `plan_add`, ölçüt kapsama kontrolü, `revise`'te `auto` görevlerinin silinmesi, `execute`'a geçiş mesajı | O-4, O-5 |
| T5 | SKILL.md ve README `auto` bölümü, ACIK-ISLER; gerçek `claude` beyniyle küçük hedefte `tasks` onayına kadar deneme | O-11 |

Sıra: T1 → T2 → T3 → T4 → T5 (her biri öncekine dayanır; paralel yok).

**Bitti ölçütü (her görev):** `npm test` yeşil, SKILL.md/README kodla çelişmez, değişiklik gerçek kullanımda denendi.

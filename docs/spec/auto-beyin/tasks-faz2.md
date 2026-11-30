# `auto` — Faz 2 görevleri

Durum: **onaylandı** (2026-11-30). İlerleme: **T6 tamam**, **T7 tamam**, **T11 tamam** (gerçek `claude` beyni + codex işçisi, 2 görev, `tasks`tan `accept`e; bulgular ACIK-ISLER.mdde), **T10 tamam** (`verify_result` + `auto confirm/reject`: testler 182/182), **T9 tamam** (`merge` + test: testler 174/174; gerçek deneme bu görevin sonunda), **T8 tamam** (`dispatch`: testler 166/166; gerçek `claude` beyni t1'i işçiye verdi, dal commit edildi, görev review oldu, ana dal temiz), T7: (testler 159/159; gerçek `claude` beyni execute adımında planı gördü ve soru sordu; `auto config --test-cmd` ve `approve accept` bu görevde eklendi), T6: (`run` çekirdeği `src/exec.mjs`'te; testler 148/148, gerçek `claude` ile `--write --worktree --task` aynı sonucu verdi).

Kaynak: [requirements.md](requirements.md) (O-4, O-7, O-8), [design-faz2.md](design-faz2.md). Görevler sıralıdır; her biri kırmızı testle başlar ve bittiğinde `npm test` yeşil, SKILL.md/README kodla çelişmez.

| Görev | Kapsam | Gereksinim |
|---|---|---|
| T6 | **Hazırlık, davranış değişmez:** `run` çekirdeği `bin`'den `src/exec.mjs`'e (`executeRun`) taşınır; `bin run` onu çağırır. Mevcut tüm testler değişmeden geçer. | O-4 (dispatch altyapısı) |
| T7 | **execute iskeleti:** `auto start --test-cmd`, `package.json` önerisi, başlangıç koşulları (git, `orkestra-hedef/*` dalı, temiz ağaç, testCmd), execute prompt'u (plan, hazır/review görevler, `plan verify` listesi, profil), `ask_user`/`plan_set`/`done` eylemleri, `accept` aşaması, `auto status` genişlemesi. | O-7, O-8 |
| T8 | **`dispatch`:** ön koşullar (hazır görev, hazır/yazabilen/pasif olmayan işçi, deneme ≤ 3), ölçüt metni + spec yollarının prompt'a eklenmesi, `--continue`, görev durumu `review`/`failed`, süreç ölünce kurtarma (`execute.current`). | O-7, O-8 |
| T9 | **`merge` + test:** `git merge --no-ff` yalnızca çalışma dalına, çakışmada `--abort` ve `waiting: error`, temiz birleşmede `testCmd` (300 sn, son 80 satır) ve sonucun sonraki prompt'a girmesi; dal silinmez. | O-7, O-8 |
| T10 | **`verify_result` + kullanıcı doğrulaması:** tüm ölçütlerin kapsanması, `test` türü `pass` için birleşmiş dal + yeşil test şartı, `user` ölçütle `waiting: confirm`, `auto confirm`/`auto reject`, `rework`/`failed` kararları, `done` yalnızca tüm görevler bitince, `auto approve accept`. | O-7, O-8 |
| T11 | **Belgeler ve gerçek deneme:** SKILL.md/README/CLAUDE.md/ACIK-ISLER; gerçek `claude` beyniyle ve codex işçisiyle küçük hedefte `tasks`tan `accept`'e kadar deneme. | O-11 |

Sıra: T6 → T7 → T8 → T9 → T10 → T11 (her biri öncekine dayanır; paralel yok).

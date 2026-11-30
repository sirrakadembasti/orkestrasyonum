# Orkestra — açık işler ve devir notu

Son güncelleme: 2026-11-30. Yeni bir oturumun (ya da yeni bir ajanın) orkestrasyonum'da nerede kalındığını bilmesi içindir. Kurallar ve yapı için [CLAUDE.md](CLAUDE.md).

## Durum
- Araç: `orkestra/` (Node ≥ 22, bağımlılıksız). `npm test` (orkestra klasöründe): 183 geçer, 1 atlanır (`ORKESTRA_INTEGRATION=1` ister).
- GitHub: `sirrakadembasti/orkestrasyonum`, **herkese açık** (gizli depoda Actions faturalama engeline takıldığı için açıldı), dal `master`. CI: Windows + Node 22, `npm test` — son çalışma yeşil.
- Yetenekler: `status` (+ `--probe`), `models`, `run` (`--write`, `--worktree`, `--continue` — worktree çalışmasının devamı `--continue --write --worktree` ile işçinin dalında, `--task`, `--need/--model/--effort`, `--timeout`, `--stream`), `plan` (init/add/set/show), `profile` (DOĞRULANAN + ÇIKIŞ), `runs`, `watch`.
- SKILL.md: beyin için **spec driven proje yürütme** (gereksinim → tasarım/taslak → görevler → uygula → ölçüt ölçüt doğrula → kullanıcı kabulü) ve not uygulaması v2'den çıkan dersler.
- Gerçek kullanımla doğrulandı: `F:\projeler\not-uygulamasi` (v2, 10 görev, 46 kabul ölçütü, kabul edildi). Pilot depo `F:\projeler\orkestra-pilot` artık yok.

## Kullanıcının sonraya bıraktıkları
1. **`auto` Faz 2 tamam (T6–T11, 2026-11-30):** `execute` aşaması (`dispatch`, `merge` + test, `verify_result`, `auto confirm/reject`, `done` → `accept`) kodlandı ve gerçek `claude` beyni + codex işçisiyle küçük bir projede (selamla; 2 görev, 14 ölçüt) `tasks`tan `accept`e kadar denendi: iki görev dispatch → merge → test yeşil → verify_result ile bitti, ana dal `main`e dokunulmadı. Denemede çıkanlar ve çözümleri (2026-11-30): (a) beyin `dispatch` prompt'una ` ```js ` yazınca iç çit `json` bloğunu erken kapatıyordu → kapanış çiti artık kendi satırında aranır (düzeltme tek adım gerektirmeden geçer); (b) `user` ölçütlü doğrulama gerçek beyinle denendi: görsel ölçütler `user` işaretlendi, `doğrulama bekliyor` çıktı, `auto confirm` ile `kabul bekliyor`a gidildi, `auto reject` ile görev yeniden dispatch edilip tekrar doğrulamaya geldi; (c) `dispatch … : aktif` artık `işi bitirdi`. Ertelenen: paralel dispatch (farklı CLIlar), `serve` ile uygulamayı ayağa kaldırma, `merge` sonrası otomatik dal temizliği.
2. **Plugin'e dönüştürme:** 2026-11-30'da karara bağlandı: **yapılmayacak**. SKILL.md açık yolla çağrılmaya devam eder (hiçbir skills klasörüne kurulmaz).
3. **Kimlikler (kullanıcının işi, anahtarlara dokunma):** OpenCode Go anahtarı; `kimi` girişi (`orkestra.config.json`'da pasif). opencode-go'ya dokunulmaması istendi.

## Yapılanlar (2026-11-21 … 2026-11-27)
- **`--continue` + `--worktree`:** Devam, işçinin dalında ve önceki kopyanın aynı geçici yolunda açılan worktree'de sürer (claude oturumu klasöre bağlı). Değişiklik o dala yeni commit olur; değişiklik yoksa dal korunur; silinmiş dal aynı adla HEAD'den açılır; dal başka yerde checkout ise ya da önceki çalışma worktree'de değilse reddedilir. `--worktree` verilmeyen devam eskisi gibi ana klasörde. Gerçek claude (haiku) ve codex ile denendi: ikisi de önceki dosyayı hatırladı, ikinci commit aynı dala düştü.
- **Küçük düzeltmeler paketi:** (D-1) salt okunur her agy çağrısının prompt'una "Yalnızca oku ve raporla; komut çalıştırma, dosya değiştirme." notu eklenir, çalışma kaydındaki prompt değişmez, iki kez eklenmez. (D-2) 0 çıkışlı kısa cevapta tek başına "401"/"unauthorized" kimlik hatası sayılmaz; `Error:` satırında ya da hatalı çıkışta sayılır, diğer kimlik kalıpları (login fail, expired…) kısa cevapta yine yakalanır.
- **Plan ↔ spec bağı:** `plan add|set --criteria G-1.1,G-1.2` görevde `criteria` alanı; `plan show` ÖLÇÜT sütunu ve (docs/spec/requirements.md varsa) kapsanmayan/bilinmeyen/kanıtlanan ölçüt satırları, `--json`da `coverage`. Spec dışı kimlik uyarı verir ama kaydedilir.
- **Birleşmiş dal temizliği:** `branches` (işçi dalları: birleşmiş/birleşmemiş/kullanımda, bağlı görev) ve `branches clean [--yes]` (varsayılan kuru çalıştırma; yalnızca birleşmiş dalları `git branch -d` ile siler). `orkestra-hedef/*` ve kullanıcı dallarına dokunmaz. Not uygulamasındaki 7 birleşmiş dal kullanıcı onayıyla silindi (2026-11-30); `orkestra-hedef/*` dalları duruyor.
- **İşçi raporundaki yollar:** worktree işçisinin raporunda geçen kopya yolları (markdown, file:///, düz; büyük/küçük harf, %20) proje klasörüne çevrilir; günlük ve `--stream` ham kalır; stderr notu dosyaların dal birleşene kadar projede olmadığını söyler. Gerçek codex ile denendi.
- **Doğrulama listesi (`plan verify`):** doğrulanacak görevlerin ölçütlerini spec metniyle `[ ] G-1.1: …` listesi olarak basar (`--task`, `--json`); salt okunur; SKILL.md adım 7 listeyi almayı ve her ölçütü yoklamayı şart koşar. Kapsam dışı kalanlar (istenirse sonraya): ölçüt türü işareti (tarayıcı/test), uygulamayı ayağa kaldıran `serve`, kanıtın plana kaydı.

- **`auto` Faz 1 (spec aşamaları):** `auto start|run|status|approve|revise|answer`. Beyin seçilen bir işçi CLI'ıdır, hep salt okunur çağrılır, JSON eylem döner (`write_spec`, `ask_user`, `plan_add`); orkestra doğrular ve uygular. Aşamalar requirements → design → tasks, her biri kullanıcı onayıyla; tasks gereksinimdeki her ölçütü kapsamak zorunda; `revise tasks` auto görevlerini ikilemeden yeniden kurar. Gerçek `claude` beyniyle hedeften 7–8 görevlik, 47 ölçütü tam kapsayan plana kadar denendi. Spec: `docs/spec/auto-beyin/`.
- **`write_spec` markdown bloğu:** belge metni JSON dizesi yerine cevaptaki ayrı bir ````markdown bloğundan alınır (içteki ``` blokları bozulmaz; eski `content` hâlâ kabul). Geçersiz-JSON kırılganlığını giderir; gerçek `claude` ile requirements ve design düzeltme adımı olmadan yazıldı.

## Küçük açık noktalar
- SKILL.md'deki spec driven bölüm gerçek bir projede uygulanarak doğrulandı; ayrıca alt ajanlarla baskı testi (writing-skills yöntemi) yapılmadı.
- Entegrasyon testi CI'da çalışmıyor (gerçek opencode ister).

## Gelecekte çalışırken
- Değişiklikleri spec driven yürüt: önce ne istendiğini netleştir, kullanıcı onayı, sonra test (kırmızı), sonra kod.
- Commit ve push yalnızca kullanıcı isteyince; push sonrası CI'ı sonuç çıkana kadar izle.

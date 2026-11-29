# Orkestra — açık işler ve devir notu

Son güncelleme: 2026-11-27. Yeni bir oturumun (ya da yeni bir ajanın) orkestrasyonum'da nerede kalındığını bilmesi içindir. Kurallar ve yapı için [CLAUDE.md](CLAUDE.md).

## Durum
- Araç: `orkestra/` (Node ≥ 22, bağımlılıksız). `npm test` (orkestra klasöründe): 144 geçer, 1 atlanır (`ORKESTRA_INTEGRATION=1` ister).
- GitHub: `sirrakadembasti/orkestrasyonum`, **herkese açık** (gizli depoda Actions faturalama engeline takıldığı için açıldı), dal `master`. CI: Windows + Node 22, `npm test` — son çalışma yeşil.
- Yetenekler: `status` (+ `--probe`), `models`, `run` (`--write`, `--worktree`, `--continue` — worktree çalışmasının devamı `--continue --write --worktree` ile işçinin dalında, `--task`, `--need/--model/--effort`, `--timeout`, `--stream`), `plan` (init/add/set/show), `profile` (DOĞRULANAN + ÇIKIŞ), `runs`, `watch`.
- SKILL.md: beyin için **spec driven proje yürütme** (gereksinim → tasarım/taslak → görevler → uygula → ölçüt ölçüt doğrula → kullanıcı kabulü) ve not uygulaması v2'den çıkan dersler.
- Gerçek kullanımla doğrulandı: `F:\projeler\not-uygulamasi` (v2, 10 görev, 46 kabul ölçütü, kabul edildi). Pilot depo `F:\projeler\orkestra-pilot` artık yok.

## Kullanıcının sonraya bıraktıkları
1. **B seçeneği — `auto` Faz 2 (uygulama ve doğrulama döngüsü):** Faz 1 (requirements/design/tasks aşamaları) bitti ve kullanıldı; `tasks` onaylanınca `auto run` Faz 2 devrini söyler ve sürdürmeyi sohbet ajanına bırakır. Faz 2 için gereksinim O-7 (görevleri `dispatch`, doğrulama, `auto confirm` ile tarayıcı ölçütleri) ve O-8 (`merge`, adım sınırı, çalışma dalı) `docs/spec/auto-beyin/requirements.md`'de onaylı; **tasarımı henüz yok**, spec driven olarak önce Faz 2 tasarımı onaylatılmalı.
2. **Plugin'e dönüştürme:** İşçi kaydı, kimlik/durum kontrolü, model katmanları ve eforla birlikte bir Claude Code eklentisi seçeneği konuşulmuştu; kullanıcı şimdilik SKILL.md'yi açık yolla çağırmayı tercih ediyor (hiçbir skills klasörüne kurulmaz).
3. **Kimlikler (kullanıcının işi, anahtarlara dokunma):** OpenCode Go anahtarı; `kimi` girişi (`orkestra.config.json`'da pasif). opencode-go'ya dokunulmaması istendi.

## Yapılanlar (2026-11-21 … 2026-11-27)
- **`--continue` + `--worktree`:** Devam, işçinin dalında ve önceki kopyanın aynı geçici yolunda açılan worktree'de sürer (claude oturumu klasöre bağlı). Değişiklik o dala yeni commit olur; değişiklik yoksa dal korunur; silinmiş dal aynı adla HEAD'den açılır; dal başka yerde checkout ise ya da önceki çalışma worktree'de değilse reddedilir. `--worktree` verilmeyen devam eskisi gibi ana klasörde. Gerçek claude (haiku) ve codex ile denendi: ikisi de önceki dosyayı hatırladı, ikinci commit aynı dala düştü.
- **Küçük düzeltmeler paketi:** (D-1) salt okunur her agy çağrısının prompt'una "Yalnızca oku ve raporla; komut çalıştırma, dosya değiştirme." notu eklenir, çalışma kaydındaki prompt değişmez, iki kez eklenmez. (D-2) 0 çıkışlı kısa cevapta tek başına "401"/"unauthorized" kimlik hatası sayılmaz; `Error:` satırında ya da hatalı çıkışta sayılır, diğer kimlik kalıpları (login fail, expired…) kısa cevapta yine yakalanır.
- **Plan ↔ spec bağı:** `plan add|set --criteria G-1.1,G-1.2` görevde `criteria` alanı; `plan show` ÖLÇÜT sütunu ve (docs/spec/requirements.md varsa) kapsanmayan/bilinmeyen/kanıtlanan ölçüt satırları, `--json`da `coverage`. Spec dışı kimlik uyarı verir ama kaydedilir.
- **Birleşmiş dal temizliği:** `branches` (işçi dalları: birleşmiş/birleşmemiş/kullanımda, bağlı görev) ve `branches clean [--yes]` (varsayılan kuru çalıştırma; yalnızca birleşmiş dalları `git branch -d` ile siler). `orkestra-hedef/*` ve kullanıcı dallarına dokunmaz. Not uygulamasında (7 birleşmiş dal) salt okunur denendi; silme kullanıcı onayı bekliyor.
- **İşçi raporundaki yollar:** worktree işçisinin raporunda geçen kopya yolları (markdown, file:///, düz; büyük/küçük harf, %20) proje klasörüne çevrilir; günlük ve `--stream` ham kalır; stderr notu dosyaların dal birleşene kadar projede olmadığını söyler. Gerçek codex ile denendi.
- **Doğrulama listesi (`plan verify`):** doğrulanacak görevlerin ölçütlerini spec metniyle `[ ] G-1.1: …` listesi olarak basar (`--task`, `--json`); salt okunur; SKILL.md adım 7 listeyi almayı ve her ölçütü yoklamayı şart koşar. Kapsam dışı kalanlar (istenirse sonraya): ölçüt türü işareti (tarayıcı/test), uygulamayı ayağa kaldıran `serve`, kanıtın plana kaydı.

- **`auto` Faz 1 (spec aşamaları):** `auto start|run|status|approve|revise|answer`. Beyin seçilen bir işçi CLI'ıdır, hep salt okunur çağrılır, JSON eylem döner (`write_spec`, `ask_user`, `plan_add`); orkestra doğrular ve uygular. Aşamalar requirements → design → tasks, her biri kullanıcı onayıyla; tasks gereksinimdeki her ölçütü kapsamak zorunda; `revise tasks` auto görevlerini ikilemeden yeniden kurar. Gerçek `claude` beyniyle hedeften 7–8 görevlik, 47 ölçütü tam kapsayan plana kadar denendi. Spec: `docs/spec/auto-beyin/`.
- **`write_spec` markdown bloğu:** belge metni JSON dizesi yerine cevaptaki ayrı bir ````markdown bloğundan alınır (içteki ``` blokları bozulmaz; eski `content` hâlâ kabul). Geçersiz-JSON kırılganlığını giderir; gerçek `claude` ile requirements ve design düzeltme adımı olmadan yazıldı.

## Küçük açık noktalar
- `skill-test/slugify.js`: ilk sürümde yazma modunu denemek için kullanılan örnek dosya; hiçbir test kullanmıyor. Silinip silinmeyeceği kullanıcıya sorulmalı.
- SKILL.md'deki spec driven bölüm gerçek bir projede uygulanarak doğrulandı; ayrıca alt ajanlarla baskı testi (writing-skills yöntemi) yapılmadı.
- Entegrasyon testi CI'da çalışmıyor (gerçek opencode ister).

## Gelecekte çalışırken
- Değişiklikleri spec driven yürüt: önce ne istendiğini netleştir, kullanıcı onayı, sonra test (kırmızı), sonra kod.
- Commit ve push yalnızca kullanıcı isteyince; push sonrası CI'ı sonuç çıkana kadar izle.

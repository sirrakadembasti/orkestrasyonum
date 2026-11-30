# CLAUDE.md — orkestrasyonum

Bu depo **orkestra**'yı geliştirir: bilgisayardaki AI CLI'larını (claude, codex, agy, copilot, kimi, opencode-go/zen/free, `opencode:<sağlayıcı>`) **işçi** olarak çalıştıran araç. Kullanıcıyla Türkçe konuş.

**Beyin ve el:** Planlayan, iş dağıtan, doğrulayan **beyin**, `orkestra/SKILL.md`'yi okuyan sohbet ajanıdır. orkestra **el**dir: işçileri tanır, çalıştırır, izler, planı saklar. Karar vermez. SKILL.md hiçbir skills klasörüne kurulmaz; kullanıcı herhangi bir projede ajana "SKILL.md yolunu oku ve uygula, proje: <yol>" der.

## Önce oku
- `ACIK-ISLER.md` — nerede kalındı, ertelenenler (`auto` Faz 2), geliştirme adayları.
- `orkestra/SKILL.md` — beynin talimatları (spec driven proje yürütme dahil). `orkestra/README.md` — kullanıcı belgesi.

## Komutlar
```sh
cd orkestra
npm test                                  # node:test, sahte CLI + mock anahtar; gerçek CLI çağrılmaz
ORKESTRA_INTEGRATION=1 npm test           # + gerçek opencode (yalnızca yerelde)
node bin/orkestra.mjs status | profile | runs | watch <kimlik> | plan show --dir P | branches --dir P | auto status --dir P
```
Node ≥ 22, **bağımlılık yok**. CI: `.github/workflows/ci.yml` (Windows, Node 22, `npm test`; `master`'a push ve PR'da).

## Yapı (`orkestra/`)
- `bin/orkestra.mjs` — CLI: `status`, `models`, `run`, `plan init|add|set|show|verify`, `profile`, `runs`, `watch`, `branches [clean]`, `auto start|run|status|approve|revise|answer|config|confirm|reject`. Bayrak ayrıştırma: `BOOLEAN_FLAGS` (write, worktree, stream, json, probe, yes) değer almaz; diğerleri sonraki argümanı `--` ile başlasa da değer alır.
- `src/workers.mjs` — işçi tanımları: her işçinin `access.read`/`access.write` bayrakları (write `null` = yazamaz; agy), `session` (preset ya da çıktıdan yakalama), `parse` (codex son mesajı stdout'tan; opencode/agy JSON).
- `src/exec.mjs` — `executeRun`: `run` komutunun çekirdeği (devam, worktree, plan görevi bağlama, çalışma kaydı); konsola yazmaz, `notify` ile bildirir. `auto` Faz 2 `dispatch` de bunu kullanacak.
- `src/runner.mjs` — süreci başlatır, zaman aşımı (varsayılan 180 sn) ve süreç ağacını öldürme, `runWorker`, `assertCanWrite`, model/efor seçimi.
- `src/classify.mjs` — çıktı → durum (`invalid_key`, `timeout`, …). **Kural:** çıkış 0 ise yalnızca işçinin cevabı taranır; cevap ≤ 200 karakterse tamamı (yalnız "401"/"unauthorized" kelimeleri hariç; bunlar ancak `Error:` satırında ya da hatalı çıkışta geçerli), daha uzunsa yalnızca `Error:` satırları (runner.mjs `errorPart`). Aksi hâlde başarılı işi anlatan "401" gibi metinler işçiyi yanlışlıkla başarısız sayar.
- `src/worktree.mjs` — `--worktree`: `orkestra/<işçi>-<zaman>` dalı ve geçici kopya, bitince commit; `--continue --worktree` dalı aynı yolda yeniden açar (`reopenWorktree`); rapordaki kopya yolları proje klasörüne çevrilir (`rewriteWorktreePaths`).
- `src/branches.mjs` — işçi dallarını listeler (birleşmiş/birleşmemiş/kullanımda) ve yalnızca birleşmiş olanları `git branch -d` ile siler (`-D` yok; `--yes` olmadan kuru çalışır).
- `src/plan.mjs` — `<proje>/.orkestra/plan.json`, dosya kilidiyle güncelleme, görev durumları todo/doing/review/done/failed/blocked; görevlerin `criteria` alanı, `docs/spec/requirements.md` ölçüt ayrıştırma, kapsama ve `plan verify` listesi.
- `src/auto-exec.mjs` — `auto` Faz 2 (execute): başlangıç koşulları (git, `orkestra-hedef/*` dalı, temiz ağaç, `testCmd`), `plan_set`/`dispatch`/`merge`/`verify_result`/`done` doğrulama ve uygulama (`verify_result`: kapsama, test kanıtı şartı, `confirm`/`reject` bekleme durumu), dispatch prompt birleştirme, `merge` (`--no-ff`, çakışmada abort) + test komutu çalıştırma, süreç ölünce kurtarma, `probe` (kullanıcının `serveCmd`/`serveUrl`'i ile sunucuyu başlatıp HTTP GET; tarayıcı yok), paralel `dispatch` (`parallel` 1–3, farklı CLI'lar) ve `cleanAfterDone` (dal temizliği); `auto confirm|reject` auto.mjs'tedir. Tasarım: `docs/spec/auto-beyin/design-faz3.md`. Tasarım: `docs/spec/auto-beyin/design-faz2.md`.
- `src/auto.mjs`, `src/brain-prompt.mjs` — orkestranın kendi yönettiği beyin (Faz 1: requirements/design/tasks): `<proje>/.orkestra/brain.json` durumu, eylem doğrulama, onay/revise/cevap, süreç kimlikli kilit; beyin seçilen bir işçi CLI'ıdır, hep salt okunur çağrılır ve yalnızca JSON eylem döner. Tasarım: `docs/spec/auto-beyin/`.
- `src/runlog.mjs` — çalışma kayıtları `~/.orkestra/runs/<kimlik>.json|.log` (`ORKESTRA_HOME`).
- `src/profile.mjs` — DOĞRULANAN (planlardaki done/failed, son çalışmanın işçisine) ve ÇIKIŞ istatistikleri.
- `src/status.mjs`, `credentials.mjs`, `catalog.mjs`, `effort.mjs`, `resolve.mjs`, `ids.mjs` — kimlik durumu, OpenCode sağlayıcı kataloğu, model katmanları (hizli/normal/derin) ve efor, komut çözümleme, kimlik üretimi.
- `orkestra.config.json` — makineye özel (git dışı, `ORKESTRA_CONFIG`): `models` ve `disabled` (kimi pasif).

## Değişmez kurallar
- **API anahtarlarını asla girme, okuma, yazdırma.** Kimlik eklemek kullanıcının işi. Testler yalnızca mock anahtar kullanır.
- **Tam yetki veren izin bayrakları eklenmez** (`--dangerously-skip-permissions` vb.). İşçiler varsayılan salt okunur; `--write` her CLI'ın en dar düzenleme modu ve yalnızca `--dir` ile. Tek istisna kimi: `--write` modu `--yolo`'dur ve rutin komutları da çalıştırır (README'de belgeli; kimi şu an pasif).
- `auto` beyni asla yazma modunda çalıştırılmaz ve `main`'e birleştirmez, push etmez, dal silmez (tek istisna: kullanıcı `auto config --clean-branches` açtıysa, bitmiş görevin birleşmiş `orkestra/*` işçi dalını yalnızca `git branch -d` ile siler); `approve`/`revise` yalnızca kullanıcının açık onayıyla çalıştırılır.
- Aynı CLI'dan iki süreç aynı anda çalıştırılmaz (eşzamanlı opencode zaman aşımına düşüyor); farklı CLI'lar paralel olabilir.
- Kullanıcı tercihleri: kimi pasif kalır; opencode-go'nun ayarına dokunulmaz; Çinli sağlayıcıların yalnızca global sürümleri listelenir (`-cn`, `.cn` elenir).
- Bir CLI bayrağı ya da davranışı değişince **SKILL.md ve README birlikte** güncellenir; ikisi kodla çelişmemeli.
- Komut satırı testleri Windows `.cmd` kabukları kullanır (`winOnly`); CI Windows'ta koşar.

## Çalışma biçimi
- Değişikliği netleştir (belirsizse sor), önce kırmızı test, sonra kod; davranış değişikliğini gerçek kullanımda da dene.
- SKILL.md değişikliği bir davranış değişikliğidir: mümkünse gerçek bir ajanla/projede dene, sonucu raporla.
- Commit ve push yalnızca kullanıcı isteyince; dal `master`. Commit mesajları Türkçe, `orkestra: …` önekiyle. Push'tan sonra CI'ı sonuç çıkana kadar izle ve sonucu bildir.
- Geri dönüşü zor adımları (birleştirme, dal/dosya silme, depo görünürlüğü) sormadan yapma.

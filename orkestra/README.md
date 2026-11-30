# orkestra

Bilgisayardaki AI CLI'larını işçi olarak yöneten orkestratör. Bağımlılık yok, Node ≥ 22.

**Beyin ve el:** Planlayan, iş dağıtan ve doğrulayan **beyin**, SKILL.md'yi okuyan AI ajanıdır (konuştuğun model). orkestra onun **eli**: işçileri tanıtır (`profile`), planı saklar (`plan`), görevleri işçilere verir (`run`), izler (`runs`, `watch`) ve oturumları sürdürür (`--continue`). Hangi işin kime gideceğine orkestra değil beyin karar verir.

Orkestranın kendisini geliştirenler için: kurallar ve yapı [../CLAUDE.md](../CLAUDE.md), nerede kalındığı ve açık işler [../ACIK-ISLER.md](../ACIK-ISLER.md).

## Nasıl çağrılır
Hiçbir skill klasörüne kurulmaz ve kendiliğinden devreye girmez. Herhangi bir projede, kullandığın AI ajanına (Claude Code, Codex, Copilot, agy, OpenCode…) şöyle yazman yeterli:

> `F:\projeler\orkestrasyonum\orkestra\SKILL.md` dosyasını oku ve uygula. Proje: `D:\kodlar\uygulamam`. Görev: giriş sayfasındaki form doğrulamasını Codex'e incelet, dosya değiştirmesin.

Ajan SKILL.md'yi okur, aracı aynı klasörde bulur ve işçiyi `--dir` ile verdiğin proje klasöründe çalıştırır.

Bir uygulamayı baştan sona orkestrasyonla geliştirmek için:

> `F:\projeler\orkestrasyonum\orkestra\SKILL.md` dosyasını oku ve uygula. Proje: `D:\kodlar\uygulamam`. Hedef: kullanıcı girişi olan bir not uygulaması. Önceliğim düşük maliyet.

Ajan beyin olarak **spec driven** ilerler; her aşamada senin onayını alır ve onaysız bir sonrakine geçmez:

1. **Gereksinim** (`docs/spec/requirements.md`): seninle görüşür; kullanıcı hikâyelerini ve numaralı kabul ölçütlerini yazar.
2. **Tasarım** (`docs/spec/design.md`): ekran taslaklarını sana gösterir; veri modeli, API ve hata mesajlarını yazar.
3. **Görevler** (`docs/spec/tasks.md`): işi uçtan uca özelliklere böler, her görevi kabul ölçütlerine bağlar ve işçilere dağıtır.
4. **Doğrulama ve kabul:** her kabul ölçütünü testle ve uygulamayı gerçekten çalıştırarak kanıtlar; sana ölçüt ölçüt rapor verir.

İşler `main`'de değil, bir çalışma dalında yürür. Proje git deposu değilse ajan sana sorup `git init` yapar, `.orkestra/`'yı `.gitignore`'a ekler ve ilk commit'i atar. `main` üzerindeyse `orkestra-hedef/<hedef>` dalını açar; işçilerin yazdıkları ve worktree dalları bu dala birleşir. Çalışma dalı `main`'e yalnızca senin onayınla birleşir.

Orkestra klasörü projenin dışında olduğu için ajan ilk seferde bu klasörü okumak ve `node` çalıştırmak için izin ister; onaylaman gerekir. Etkileşimsiz modda (`opencode run`, `claude -p` gibi) bu izin otomatik reddedilir; o modda ajanın ayarında `F:\projeler\orkestrasyonum\orkestra\*` için okuma izni tanımlı olmalı.

## İşçiler
| İşçi | Ne | Faturalama |
|---|---|---|
| `claude`, `codex`, `agy`, `copilot` | Kendi CLI'ları | CLI'ın kendi aboneliği |
| `kimi` | Kimi Code CLI | CLI ayarına bağlı (Moonshot API ya da abonelik) |
| `opencode-go` | OpenCode Go modelleri | abonelik |
| `opencode-zen` | OpenCode Zen'in ücretli modelleri | token (kredi) |
| `opencode-free` | OpenCode Zen'in sınırlı ücretsiz modelleri | ücretsiz |
| `opencode:<sağlayıcı>` | `/connect` ile bağlanan sağlayıcılar (MiniMax, Kimi, MiMo…) | abonelik veya token |

Çinli sağlayıcıların yalnızca global sürümleri listelenir (`-cn` ve `.cn` uç noktaları elenir).

## Komutlar
```bash
node bin/orkestra.mjs status            # kurulum + kimlik durumu (ücretsiz)
node bin/orkestra.mjs status --probe    # her bağlı işçiye kısa test gönderir (kredi harcar)
node bin/orkestra.mjs models opencode-go
node bin/orkestra.mjs run codex --dir "D:/kodlar/uygulamam" --need derin -- "görev"
node bin/orkestra.mjs run opencode:minimax --model MiniMax-M3 --effort high -- "görev"
```

## Model ve efor
- Efor: `low | medium | high | xhigh | max`; varsayılan **medium (normal)**.
- İhtiyaç: `hizli` (hızlı model + low), `normal` (normal model + medium), `derin` (derin model + high).
- Açıkça verilen `--model` / `--effort` ihtiyaç profilini geçersiz kılar.
- CLI'ı desteklemeyebilecek işçilere (Copilot, OpenCode) `medium` için bayrak gönderilmez; kendi varsayılanları kullanılır.

`--dir` verilmezse işçi komutun çalıştırıldığı klasörde çalışır.

## Okuma ve yazma
İşçiler varsayılan olarak **salt okunur** başlatılır. `--write` (yalnızca `--dir` ile) her CLI'da dosya düzenlemeye izin veren en dar modu açar:

| İşçi | Varsayılan (okuma) | `--write` |
|---|---|---|
| claude | `--permission-mode plan` | `--permission-mode acceptEdits` |
| codex | `-c sandbox_mode="read-only"` | `-c sandbox_mode="workspace-write"` (yalnızca proje klasörü) |
| copilot | `--deny-tool=write` | `--allow-tool=write` |
| agy | `--mode plan` | — desteklenmiyor (etkileşimsiz modda komut izni beklerken boş dönüyor; `--write` reddedilir) |
| kimi | `--plan` | `--yolo` (rutin komutları da çalıştırır) |
| opencode* | `--agent plan` | varsayılan `build` ajanı |

```bash
node bin/orkestra.mjs run codex --dir "D:/kodlar/uygulamam" --write -- "src/slugify.js'deki Türkçe karakter hatasını düzelt, başka dosyaya dokunma"
```

## İzleme
Her `run` bir kimlik alır (`[izleme] kimlik: …` stderr'e yazılır) ve işçinin çıktısı geldikçe `~/.orkestra/runs/<kimlik>.log` dosyasına eklenir (`ORKESTRA_HOME` ile değiştirilebilir).

```bash
node bin/orkestra.mjs runs            # son çalışmalar: durum, başlayalı, son çıktıdan beri
node bin/orkestra.mjs watch <kimlik>  # bir çalışmanın ayrıntısı ve günlüğün son satırları
node bin/orkestra.mjs run codex --dir "D:/kodlar/uygulamam" --stream -- "görev"   # çıktıyı canlı bas
```

"Son çıktıdan beri" süresi uzadıysa işçi takılmış olabilir. `kayıp (süreç yok)` ise orkestra süreci iş bitmeden öldü demektir.

## Oturum sürekliliği (`--continue`)
İşçi önceki görevini hatırlasın diye aynı oturumda devam ettirilebilir:

```bash
node bin/orkestra.mjs run codex --dir "D:/kodlar/uygulamam" -- "src/api.js'deki hataları bul"
# [izleme] oturum: … · devam için: --continue codex-20261118-101500-a1b2
node bin/orkestra.mjs run codex --continue codex-20261118-101500-a1b2 -- "en kritik olanı için düzeltme öner"
```

| İşçi | Yeni oturum | Devam |
|---|---|---|
| claude | `--session-id <uuid>` (kimliği orkestra üretir) | `--resume <uuid>` |
| copilot | `--session-id <uuid>` (kimliği orkestra üretir) | aynı |
| codex | çıktıdaki `session id:` satırı | `exec resume <kimlik>` |
| opencode* | `--format json` olaylarındaki `sessionID` | `--session <kimlik>` |
| agy | `--output-format json` sonucundaki `conversation_id` | `--conversation <kimlik>` |
| kimi | — desteklenmiyor | — |

Devam, önceki çalışmanın işçisiyle ve klasöründe yapılır; okuma/yazma modu her çağrıda ayrıca verilir. Önceki çalışma `--worktree` ile yapıldıysa ve devam da işçinin dalında olsun istiyorsan `--write --worktree` ekle (bkz. Paralel yazma). OpenCode ve agy JSON biçiminde çalıştırılır; orkestra metni ve hata mesajlarını JSON'dan çıkarır (`--stream` ham JSON olaylarını gösterir). agy bir izin reddi yüzünden boş dönerse durum `izin reddedildi` olur. agy komut yasağı olmayan prompt'ta komut deneyip boş döndüğü için, salt okunur her agy çağrısının prompt'una orkestra "Yalnızca oku ve raporla; komut çalıştırma, dosya değiştirme." notunu ekler (çalışma kaydındaki prompt değişmez).

Başarılı (0 çıkışlı) cevapta kimlik hatası taranırken kısa cevabın tamamı, uzun cevabın yalnızca `Error:` satırları bakılır; "401" ya da "unauthorized" kelimesi tek başına (ör. "API 401 döner") hata sayılmaz, ancak `Error:` satırında ya da hatalı çıkışta sayılır.

## Paralel yazma (`--worktree`)
Birden fazla işçi aynı projede aynı anda yazacaksa `--write --worktree` kullan (proje git deposu olmalı):

```bash
node bin/orkestra.mjs run codex          --dir "D:/kodlar/uygulamam" --write --worktree -- "API katmanını yaz" &
node bin/orkestra.mjs run opencode-free  --dir "D:/kodlar/uygulamam" --write --worktree -- "testleri yaz" &
wait
```

Her işçi kendi dalında (`orkestra/<işçi>-<zaman>`) ve ayrı bir kopyada çalışır; ana klasöre dokunulmaz. Bitince değişiklikler o dala commit edilir, kopya silinir ve çıktı dal adını verir. Birleştirme otomatik değildir:

```bash
git -C "D:/kodlar/uygulamam" merge --no-ff orkestra/codex-20261118-101500-a1b2
```

İşçinin raporu geçici kopyanın dosya yollarını verebilir (markdown bağlantısı, `file:///` hata izi, düz yol). Kopya silindiği için orkestra yazdırılan çıktıda ve `--json`un `output` alanında bu yolları proje klasörüne çevirir ve stderr'e not düşer; dosyalar dal birleştirilene kadar projede bulunmaz, dalın içeriğine `git show <dal>:<dosya>` ile bakılır. Çalışma günlüğü (`~/.orkestra/runs/<kimlik>.log`) işçinin ham çıktısı olarak değişmez; `--stream` çıktısı da ham akar.

Birleştirilen dallar birikir; `branches` onları listeler, `branches clean` siler:

```bash
node bin/orkestra.mjs branches --dir "D:/kodlar/uygulamam"          # işçi dalları, durumu ve bağlı plan görevi
node bin/orkestra.mjs branches clean --dir "D:/kodlar/uygulamam"    # kuru çalıştırma: silinecekleri listeler
node bin/orkestra.mjs branches clean --dir "D:/kodlar/uygulamam" --yes   # birleşmiş dalları siler
```

Yalnızca `orkestra/<işçi>-<zaman>` dalları işlenir. Durum **birleşmiş** (ucu geçerli dalda), **birleşmemiş** ya da **kullanımda** (bir kopyada checkout edilmiş, işçi çalışıyor olabilir) olur; yalnızca birleşmiş dallar ve yalnızca `--yes` ile silinir. Silme `git branch -d` iledir (`-D` yok); `orkestra-hedef/*` ve kullanıcının dallarına dokunulmaz. Squash ile birleştirilen dallar git'e göre birleşmemiştir, silinmez. Planda görevin `branch` alanı dal silinse de korunur.

Worktree işçisine aynı oturumda düzeltme vermek için `--continue` ile `--worktree` birlikte kullanılır:

```bash
node bin/orkestra.mjs run codex --continue codex-20261118-101500-a1b2 --write --worktree -- "testteki hatayı düzelt"
```

İşçinin dalı önceki kopyanın **aynı yolunda** yeniden açılır (bazı CLI'ların oturumu klasöre bağlıdır), değişiklik o dala yeni commit olarak eklenir ve kopya yine silinir. Değişiklik yoksa dal korunur; önceki çalışma hiçbir şey değiştirmediği için dal silinmişse aynı adla güncel HEAD'den açılır. Dal başka bir yerde checkout edilmişse ya da önceki çalışma worktree'de değilse komut reddedilir.

Makineye özel ayar bu klasördeki `orkestra.config.json` dosyasıdır (git'e girmez):
```json
{
  "models": { "codex": { "deep": "gpt-6-luna" }, "opencode:minimax": { "normal": "MiniMax-M3" } },
  "disabled": ["kimi"]
}
```
- `models`: işçinin hızlı/normal/derin model katmanları.
- `disabled`: **pasif** işçiler. Durumda "pasif" görünür, `--probe` ile test edilmez, `run` reddeder. Açmak için listeden çıkar.

## İşçi profili (`profile`)
Beynin karar vermesi için her işçinin durumu, yazabilip yazamadığı, oturum desteği, faturalaması, kısa notu ve geçmişi. Canlı test yapmaz, kredi harcamaz. Geçmiş iki ayrı sütundur:
- **DOĞRULANAN (bitti/kapanan):** beynin kararı. Çalışmaların yapıldığı projelerdeki planlardan okunur; "bitti" ya da "başarısız" kapanmış görevler, görevin son çalışmasının işçisine sayılır.
- **ÇIKIŞ (başarılı/toplam · ort.):** işçinin nasıl bittiği. Zaman aşımına düşen ya da bağlantısı kopan işçinin işi yine de tamam olabilir; pilotta opencode-free'nin çıkışı 1/3, doğrulananı 3/3'tü.

```bash
node bin/orkestra.mjs profile          # tablo
node bin/orkestra.mjs profile --json   # beynin okuması için
```

## Plan (`plan`)
Beynin kalıcı planı projede tutulur: `<proje>/.orkestra/plan.json`. Bağlam kaybolsa ya da oturum değişse bile süreç buradan devam eder.

```bash
node bin/orkestra.mjs plan init --dir P -- "Not uygulaması"
node bin/orkestra.mjs plan add  --dir P --worker codex -- "API katmanını yaz"
node bin/orkestra.mjs plan add  --dir P --depends t1 --criteria G-2.1,G-2.3 --note "testler geçmeli" -- "API testlerini yaz"
node bin/orkestra.mjs plan show --dir P            # görevler, hazır olanlar, doğrulanacaklar
node bin/orkestra.mjs plan verify --dir P          # doğrulanacak görevlerin ölçüt kontrol listesi
node bin/orkestra.mjs run codex --dir P --write --task t1 -- "API katmanını yaz"
node bin/orkestra.mjs plan set t1 --dir P --status done --note "testler geçti"
```

Görev durumları: `yapılacak` → `çalışıyor` → `doğrulanacak` → `bitti` (ya da `başarısız` / `engelli`). `run --task` görevi başlarken "çalışıyor", işçi başarıyla bitince **"doğrulanacak"** yapar; "bitti" kararı sonucu kontrol eden beyindedir. Paralel işçilerin plan güncellemeleri dosya kilidiyle sıraya girer. `.orkestra/` klasörünü projenin git'ine almak ya da `.gitignore`'a eklemek proje sahibinin tercihidir.

**Doğrulama listesi (`plan verify`):** "doğrulanacak" durumundaki her görev için başlık, işçi, son çalışma, dal, notlar ve görevin ölçütleri `[ ] G-1.1: <spec metni>` satırları olarak basılır; böylece hiçbir ölçüt yoklanmadan atlanmaz. Metin `docs/spec/requirements.md`'deki satırdan gelir (dosya yoksa yalnızca kimlik; spec'te olmayan kimlik "spec'te yok" etiketi alır). Ölçütü olmayan görev uyarıyla listelenir. `--task tN` yalnızca o görevi, durumundan bağımsız gösterir; `--json` makine okunur çıktı verir. Komut planı değiştirmez ve hiçbir şey çalıştırmaz: ölçütleri tarayıcıda ya da terminalde gerçekten yoklamak beynin işidir.

**Kabul ölçütleri (`--criteria`):** Görev, karşıladığı spec ölçütlerinin kimliklerini (`G-2.3` biçimi) `plan add --criteria` ile taşır; `plan set <görev> --criteria …` listeyi değiştirir. `plan show` tablosunda ÖLÇÜT sütunu görünür. Projede `docs/spec/requirements.md` varsa (satır başında `G-2.3:`, `- G-2.3:`, `**G-2.3**:` biçimleri okunur) tablonun altına üç satır eklenir: `kapsanmayan ölçüt` (hiçbir göreve bağlanmamış), `bilinmeyen ölçüt` (görevde var, spec'te yok) ve `ölçüt kanıtlanan n/N` (yalnızca "bitti" görevlerin ölçütleri). Spec'te olmayan bir kimlik girilirse uyarı verilir ama kaydedilir; spec dosyası yoksa kapsama satırları çıkmaz. `plan show --json` çıktısında `coverage` alanı vardır (spec yoksa `null`).

## Kendi yönettiği beyin (`auto`)
Normalde beyin, SKILL.md'yi okuyan sohbet ajanıdır. `auto` ile beyin, seçtiğin bir **işçi CLI'ı** olur (örn. `claude`): orkestra onu her adımda **salt okunur** çağırır, beyin kararını tek bir JSON eylem bloğu olarak döner (belge metni ayrı bir ````markdown bloğunda gelir; JSON dizesine sığdırılmaz), dosyaları ve planı orkestra yazar. API anahtarı kullanılmaz; beyin dosya yazamaz, komut çalıştıramaz. Şu an **Faz 1** hazır: gereksinim, tasarım ve görev aşamaları. Uygulama/doğrulama döngüsü (Faz 2) henüz yok; `tasks` onaylanınca spec ve plan hazırdır ve SKILL.md akışıyla sürdürülür. Tasarım ve gereksinimler: [../docs/spec/auto-beyin/](../docs/spec/auto-beyin/).

```bash
node bin/orkestra.mjs auto start  --dir P --brain claude [--need derin] [--max-steps 40] -- "Giriş yapılan bir not uygulaması"
node bin/orkestra.mjs auto run    --dir P                  # beyni bir şey beklenene kadar çalıştırır
node bin/orkestra.mjs auto answer --dir P -- "Öğrenciler kullanacak"   # beynin sorusunu cevapla
node bin/orkestra.mjs auto confirm t3 --dir P [--note "baktım"]   # kendi doğruladığın görevi bitir
node bin/orkestra.mjs auto reject t3 --dir P -- "form görünmüyor"  # doğrulama başarısız: görev yapılacak'a döner
node bin/orkestra.mjs auto config --dir P --test-cmd "npm test"          # uygulama aşamasının test komutu ("" = testsiz)
node bin/orkestra.mjs auto config --dir P --serve-cmd "npm start" --serve-url http://localhost:3000   # beyin probe ile sayfaları HTTP ile yoklayabilir
node bin/orkestra.mjs auto config --dir P --parallel 2                    # bağımsız görevler farklı CLI'larla aynı anda (1-3; varsayılan 1)
node bin/orkestra.mjs auto config --dir P --clean-branches                # bitmiş görevin birleşmiş işçi dalını git branch -d ile siler (varsayılan kapalı)
node bin/orkestra.mjs auto approve accept --dir P                       # tüm görevler bitince, işi kabul edince
node bin/orkestra.mjs auto approve requirements --dir P    # docs/spec/requirements.md'yi okuduktan sonra
node bin/orkestra.mjs auto revise  design --dir P -- "Mobil görünümü de yaz"   # onaylamayıp yeniden yazdır
node bin/orkestra.mjs auto status --dir P [--json]
```

- **Aşamalar:** `requirements` → `design` → `tasks` → `execute`. İlk üçü senin onayını bekler; onaysız aşama atlanmaz, onaylanan aşamaya geri dönülmez. `auto run` bir şey beklenince durur: `cevap bekliyor` (beyin sordu), `onay bekliyor: <aşama>` (belge yazıldı), `hata: …` `kabul bekliyor` (tüm görevler bitti). `tasks` onaylanınca `auto run` uygulama aşamasının ortamını denetler: git deposu, commit edilmiş spec ve temiz ağaç, `orkestra-hedef/*` dalında olmak ve `auto config --test-cmd` (ya da `auto start --test-cmd`) ile verilmiş test komutu (testsiz için `""`); eksik olanı `hata:` ile söyler. Beyin hazır görevleri sırayla yazabilen işçilere verir (`dispatch`): işçi yazma modunda kendi worktree dalında çalışır, görev `doğrulanacak` olur, görevin ölçütlerinin tam metni işçi prompt'una orkestra tarafından eklenir; görev başına en çok 3 deneme, işçi zaman aşımı `--worker-timeout sn` (varsayılan 900). Doğrulanacak görevin dalını beyin `merge` ile ister: orkestra yalnızca çalışma dalına `git merge --no-ff` yapar (çakışırsa birleşmeyi geri alır, `hata:` ile hangi dosyaların çakıştığını söyler ve durur), temiz birleşmede senin test komutunu çalıştırır (en çok 300 sn; çıktının son 80 satırı beyne gösterilir) ve işçi dalını silmez. Test kırmızıysa birleşme geri alınmaz. Birleşmiş görevi beyin `verify_result` ile doğrular: görevin her ölçütü için sonuç verir; `test` türü `pass` yalnızca dal birleşmiş ve birleşmeden sonraki test yeşilse kabul edilir, tarayıcıda/ekranda bakılacak ölçütler `user` işaretlenir. `user` ölçütü olan görev `doğrulanacak`ta kalır ve `doğrulama bekliyor: …` ile durur: kendin bakıp `auto confirm <görev>` (görev biter) ya da `auto reject <görev> -- "neden"` (görev yapılacak'a döner, neden beyne gösterilir) dersin. Başarısız ölçütte beyin `rework` ya da `failed` verir.
- **Belgeler:** beyin yalnızca `docs/spec/requirements.md`, `design.md` ve `tasks.md` dosyalarını yazar (kullanıcının kendi dosyasını ezmez). Gereksinimde ölçütler satır başında `G-1.1: …` biçiminde olmalıdır. `tasks` aşamasında beyin her görevi `plan_add` ile plana ekler; gereksinimdeki hiçbir ölçüt görevsiz kalamaz, kalırsa cevap reddedilir. `auto revise tasks` auto'nun eklediği yapılacak görevleri silip yeniden kurar, elle eklediklerine dokunmaz.
- **Dayanıklılık:** durum `.orkestra/brain.json`'dadır (atomik yazılır); süreç ölürse `auto run` kaldığı yerden sürer. Aynı projede iki `auto run` çalışmaz; çalışırken `approve`/`revise` reddedilir. Geçersiz bir beyin cevabı için tek düzeltme adımı yapılır, olmazsa `hata` ile durur; `--max-steps` (varsayılan 40) aşılınca da durur. Beyin çağrıları `runs` listesinde "okuma" erişimiyle görünür; her çağrı için zaman aşımı `--timeout` (varsayılan 600 sn).
- **Ek ayarlar (`auto config`):** `--serve-cmd`/`--serve-url` verirsen beyin `probe` eylemiyle birleşmiş görevin sayfalarını yoklayabilir: orkestra sunucuyu başlatır, verilen yollara GET atar (durum kodu + metin içeriyor mu), sunucuyu kapatır; tarayıcı ve JavaScript yoktur, bu yüzden görünüm/tıklama ölçütleri `user` kalır; yalnızca yerel adres (localhost/127.0.0.1) kabul edilir. `--parallel N` bir cevapta en çok N bağımsız görevin farklı işçi CLI'larına aynı anda verilmesine izin verir (birleştirme yine sıralı; aynı dosyalara dokunan görevler birleştirmede çakışır). `--clean-branches` açıksa görev `done` olunca birleşmiş `orkestra/*` işçi dalı `git branch -d` ile silinir.
- **Sınırlar:** `main`'e birleştirme ve push yoktur, dal silme yalnızca `--clean-branches` açıkken birleşmiş işçi dalları içindir; pasif işçiler görev alamaz. Tarayıcıda/ekranda bakılması gereken (`user`) ölçütleri sen doğrularsın (`auto confirm`/`auto reject`).

## Kimlik durumları
`aktif`, `bağlı değil`, `anahtar süresi dolmuş`, `geçersiz anahtar`, `bakiye/kredi yok`, `abonelik/lisans yok`, `giriş gerekli`, `model desteklenmiyor`, `zaman aşımı`, `kurulu değil`.
Kimlik bilgisi `~/.local/share/opencode/auth.json` ve sağlayıcı ortam değişkenlerinden okunur; anahtarlar asla çıktıya yazılmaz.

## Testler
```bash
npm test                                   # birim testleri (sahte CLI + mock anahtar)
ORKESTRA_INTEGRATION=1 npm test            # + gerçek opencode, geçici klasörde mock anahtarla
```

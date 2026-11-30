---
name: orkestra
description: Use only when the user explicitly asks to use orkestra (e.g. "orkestra ile", "orkestra SKILL.md'yi oku", "görevi orkestra ile Codex'e ver") to hand a task in a given project directory to another AI CLI on this computer - Codex, Antigravity (agy), GitHub Copilot CLI, Kimi Code, OpenCode, or OpenCode-connected providers like MiniMax, Kimi, MiMo, Qwen, GLM - or to check which of those providers are active.
disable-model-invocation: true
---

# orkestra

## Genel bakış
Bilgisayardaki AI CLI'larını **işçi** olarak yönetir: kimlik ve abonelik durumunu kontrol eder, model ve eforu seçer, görevi verilen proje klasöründe çalıştırır ve sonucu sınıflandırır.

Bu talimatlar hangi AI ajanında çalışıyorsan (Claude Code, Codex, Copilot, agy, OpenCode, Kimi…) aynen geçerlidir. Tek koşul komut çalıştırabilmen.

## Araç yolu
Araç, **bu SKILL.md dosyasının bulunduğu klasördeki** `bin/orkestra.mjs` dosyasıdır. Kullanıcının sana verdiği SKILL.md yolunu kullan; başka bir konum varsayma. Şu anki yer:

```bash
O='node F:/projeler/orkestrasyonum/orkestra/bin/orkestra.mjs'
```

SKILL.md başka bir yerden okunduysa yolu ona göre değiştir. Node ≥ 22 gerekir.

## Komutlar
```bash
$O status                    # ücretsiz: kurulu mu, kimlik girilmiş mi
$O status --probe            # her işçiye kısa test gönderir — KREDİ HARCAR
$O models <işçi>             # katmanlar ve kullanılabilir modeller
$O run <işçi> --dir "<proje yolu>" [--write [--worktree]] [--need hizli|normal|derin] [--model m] [--effort low|medium|high|xhigh|max] [--timeout sn] [--stream] [--json] -- "<prompt>"
$O run <işçi> --continue <çalışma kimliği> -- "<devam prompt'u>"   # aynı oturumda, aynı klasörde devam
$O runs                      # son çalışmalar: durum, başlayalı, son çıktıdan beri
$O watch <kimlik>            # bir çalışmanın durumu ve günlüğün son satırları
$O branches --dir "<proje>"             # işçi dalları: birleşmiş / birleşmemiş / kullanımda, bağlı görev
$O branches clean --dir "<proje>" [--yes]   # birleşmiş işçi dallarını siler; --yes olmadan yalnızca listeler
$O profile                   # işçi profili: durum, yazabilir mi, oturum, maliyet, geçmiş başarı (ücretsiz)
$O plan init --dir "<proje>" -- "<hedef>"
$O plan add  --dir "<proje>" [--worker w] [--depends t1,t2] [--criteria G-1.1,G-1.2] [--note "…"] -- "<görev>"
$O plan set <görev> --dir "<proje>" [--status todo|doing|review|done|failed|blocked] [--criteria G-1.1,G-1.2] [--note "…"]   # --criteria listeyi değiştirir
$O plan show --dir "<proje>" [--json]   # görevler, hazır olanlar, doğrulanacaklar
$O plan verify --dir "<proje>" [--task tN] [--json]   # doğrulanacak görevlerin ölçüt kontrol listesi (salt okunur)
$O auto start --dir "<proje>" --brain <işçi> [--need hizli|normal|derin] [--max-steps n] -- "<hedef>"   # orkestranın kendi beyni (aşağıda)
$O auto run --dir "<proje>" [--timeout sn]      # beyni onay/cevap/hata beklenene kadar çalıştırır
$O auto status --dir "<proje>" [--json]         # aşama, bekleme nedeni, adım sayısı, son kararlar
$O auto approve <aşama> --dir "<proje>" [--note "…"]   # bekleyen aşama belgesini onaylar
$O auto revise <aşama> --dir "<proje>" -- "<not>"      # belgeyi notla yeniden yazdırır
$O auto answer --dir "<proje>" -- "<cevap>"            # beynin sorusunu cevaplar
$O auto confirm <görev> --dir "<proje>" [--note n]   # user ölçütleri doğrulandı: görev done
$O auto reject <görev> --dir "<proje>" -- "<neden>"  # doğrulama başarısız: görev todo
$O auto config --dir "<proje>" --test-cmd "npm test"   # uygulama aşamasının test komutu ("" = testsiz)
$O auto config --dir "<proje>" --serve-cmd "npm start" --serve-url http://localhost:3000   # beynin probe eylemi için (yalnızca yerel adres)
$O auto config --dir "<proje>" --parallel 2           # eşzamanlı işçi sayısı (1-3; farklı CLI'lar)
$O auto config --dir "<proje>" --clean-branches       # bitmiş görevin birleşmiş işçi dalını siler (varsayılan kapalı)
$O run <işçi> --dir "<proje>" --task <görev> … -- "<prompt>"   # çalışmayı plandaki göreve bağlar
```

## Proje yürütme (beyin sensin, spec driven)
Kullanıcı bir uygulamanın orkestrasyonla oluşturulmasını ya da geliştirilmesini istediğinde **planlayan, iş dağıtan, izleyen ve doğrulayan sensin**; orkestra yalnızca kararlarını uygular.

**Kod spec'ten, spec kullanıcının onayından gelir.** Proje üç belgeyle yürür: `docs/spec/requirements.md` → `docs/spec/design.md` → `docs/spec/tasks.md`. Her belge kullanıcıya gösterilir ve **açık onayı alınmadan bir sonraki aşamaya geçilmez**; spec onaylanmadan işçiye kod yazdırılmaz. Tek cümlelik hedef ("giriş yapılan bir not uygulaması") spec değildir: eksik olan her şeyi sen tahmin edersen ürün senin tahminin olur, kullanıcının istediği değil.

1. **Proje yolu ve öncelik:** Kullanıcıdan al; belirsizse sor (maliyet/hız/kalite).
2. **Git ve çalışma dalı:** İşler `main`'de değil, bir çalışma dalında yürür.
   - Proje git deposu değilse (`git -C P rev-parse --is-inside-work-tree` başarısız): kullanıcıya sorup `git init`, `.orkestra/` satırını `.gitignore`'a ekle ve mevcut dosyalarla ilk commit'i at. Dosyaları commit'e katacağın için onaysız yapma.
   - Depo var ama hiç commit yoksa: ilk commit'i yine kullanıcıya sorarak at (`--worktree` en az bir commit ister).
   - Depo var ve `.orkestra/` yoksayılmıyorsa (`git -C P check-ignore -q .orkestra/` başarısız): plan dosyası yanlışlıkla commit'e girebilir. Kullanıcıya `.gitignore`'a eklemeyi öner; kabul ederse ekleyip commit et, istemezse olduğu gibi bırak.
   - `main`/`master` üzerindeysen: önce commit edilmemiş değişiklik var mı bak (`git status --short`); varsa ne yapılacağını kullanıcıya sor. Sonra `orkestra-hedef/<hedefin-kısa-adı>` dalı aç ve ona geç (`git -C P switch -c …`). Böyle bir dal zaten varsa (kaldığın yerden devam) yenisini açma, ona geç.
   - Başka bir daldaysan o dal kullanıcının seçimidir; olduğu gibi kullan.
   - Tüm `--write` işleri ve worktree dallarının birleştirilmesi bu çalışma dalında yapılır. Çalışma dalını `main`'e birleştirmek yalnızca kullanıcının açık onayıyla olur.
3. **Gereksinim (`requirements.md`) — kullanıcıyla görüşerek:**
   - Sor, tahmin etme: kim kullanacak ve ne için; olmazsa olmaz özellikler, olsa iyi olanlar, kapsam dışı olanlar; görünüş ve his (örnek aldığı bir uygulama var mı); hangi cihazlarda; kullanıcı adı/şifre gibi kurallarda beklentisi. Seçenekli sorularla ilerle, bir seferde birkaç soru.
   - Yaz: kullanıcı hikâyeleri ("… olarak … isterim, böylece …") ve her biri için **numaralı kabul ölçütleri** (`G-2.3: Kullanıcı adı kurala uymuyorsa alanın altında neyin yanlış olduğu yazar`). Ölçüt kullanıcının gözünden ve gözlemlenebilir olmalı ("hızlı olmalı" değil, "liste 1 sn içinde görünür"). Yanlış girdi, boş durum, bağlantı/sunucu hatası, uzun metin, Türkçe karakter gibi kenar durumlarını da ölçüt olarak yaz. Kapsam dışını açıkça yaz.
   - Kullanıcıya göster; düzeltmelerini işle; **onay al**.
4. **Tasarım (`design.md`):**
   - Ekran akışları ve **her ekranın taslağı**: kullanıcının görebileceği biçimde (HTML taslak ya da görsel); sözlü tarif yetmez. Her ekranın boş, yükleniyor, hata ve dolu hâli; mobil görünüm. Görsel dil: renkler, yazı tipi, boşluklar. Ekrandaki metinler ve hata mesajlarının tam metni.
   - Teknik tasarım: veri modeli, API/modül arayüzleri, hata durumları, teknik seçimler ve gerekçeleri. Her kararın hangi kabul ölçütüne hizmet ettiğini belirt.
   - Kullanıcıya göster (taslakları açıp ekran görüntüsüyle ya da sayfa olarak); **onay al**.
5. **Görevler (`tasks.md`) ve plan:**
   - Görevleri **dikey dilimler** halinde böl: her görev bir kullanıcı hikâyesini uçtan uca bitirir ("kayıt olma", "notlarda arama"), modüllere göre değil ("store", "sunucu", "arayüz"). Her görev karşıladığı kabul ölçütlerinin kimliklerini ve ilgili spec bölümlerini yazar.
   - `$O profile` ile ekibi tanı. Yalnızca hazır işçileri kullan; `canWrite: hayır` olanlara yazma işi verme. **DOĞRULANAN** işin kalitesidir (beynin plandaki "bitti" kararları); **ÇIKIŞ** işçinin nasıl bittiğidir (zaman aşımı, bağlantı kopması): düşük çıkış oranı işçinin yavaş ya da kararsız olduğunu gösterir, ona daha uzun `--timeout` ver. Arayüz ve kullanıcı deneyimi işi de kalite ister; işçiyi maliyetten önce yeteneğe göre seç.
   - Plan varsa `plan show` ile kaldığın yerden devam et; yoksa `plan init`. Görevleri `plan add --criteria G-2.1,G-2.3` ile kabul ölçütlerine bağla (`--note` serbest metindir, ölçüt kimliği için kullanma); bağımlılıkları `--depends` ile yaz. `plan show` spec'teki (`docs/spec/requirements.md`, satır başında `G-2.3:` biçimi) ölçütlerle karşılaştırıp **kapsanmayan** (hiçbir göreve bağlanmamış), **bilinmeyen** (spec'te olmayan) ve **kanıtlanan** (bitti görevlerin) ölçütleri gösterir: kapsanmayan ölçüt kalmadan uygulamaya başlama. `tasks.md`'yi kullanıcıya göster.
6. **Uygula:** `plan show`'daki **hazır** görevleri başlat: `run <işçi> --dir P --task tN …`. Prompt'a görevi, karşılayacağı kabul ölçütlerinin **tam metnini**, okuması gereken spec dosyalarının yollarını ve dokunabileceği dosyaları yaz; her kabul ölçütü için önce test yazmasını iste. Birbirinden bağımsız görevleri farklı CLI'lara paralel ver; aynı projeye paralel yazanlara `--write --worktree` kullan. Uzun işleri arka planda başlatıp `watch` ile izle.
   - Dosya sınırı koyarken bağlı kayıtları unutma: işçi yeni bir dosya eklerse onu tanıtan yerleri de (statik dosya izin listesi, yönlendirme, dışa aktarma dizini, `package.json` betikleri) güncelleyebilmeli. Aksi hâlde testler geçer ama uygulama açılmaz.
   - Worktree'de çalışmış bir işçiye düzeltme verirken `--continue <kimlik> --write --worktree` kullan: oturum işçinin kendi dalında sürer, düzeltme o dala yeni commit olur; dalı daha önce birleştirdiysen yeniden birleştir. `--worktree` verilmezse devam ana klasörde yazar.
7. **Doğrula — ölçüt ölçüt:** İşçi bitince görev **doğrulanacak** olur. İşçinin "testler geçti" raporu kanıt değildir.
   - Dalı birleştirdikten sonra testleri **kendin** çalıştır: işçinin kopyasında başka görevlerin dosyaları yoktu, birleşince kırılabilir.
   - **Önce listeyi al:** `plan verify --dir P` (tek görev için `--task tN`) doğrulanacak görevlerin ölçütlerini spec metniyle `[ ] G-1.1: …` kontrol listesi olarak basar. Listedeki **her** ölçütü sırayla yokla; atladığın ya da kanıtlayamadığın ölçüt kalırsa görevi `done` yapma. Ölçüt bağlı olmayan görev (listede "ölçüt bağlı değil" yazar) için önce `plan set tN --criteria …` ile bağla. Kabul raporunda her ölçüt için kanıtı yaz.
   - Görevin her kabul ölçütünü tek tek kanıtla: otomatik test ve uygulamayı gerçekten çalıştırıp tarayıcıda/terminalde senaryo. Senaryoyu yalnızca kurallara uyan girdilerle değil, gerçek bir kullanıcının yazacağı girdilerle de dene: yanlış, boş, kısa, uzun, Türkçe karakterli, boşluklu.
   - Ekranı onaylı taslakla karşılaştır; ekran görüntüsüne "çalışıyor mu" diye değil "taslaktaki gibi ve iyi görünüyor mu" diye bak. Görsel bozukluk da ölçüt ihlalidir.
   - İşçiler genellikle tarayıcı açamaz; arayüz ölçütlerini (görünüm, odak, klavye, hız) yalnızca DOM'suz testlerle "doğrulanmış" sayar. Arayüz ölçütü tarayıcıda senin denemen olmadan bitti sayılmaz.
   - Hız ölçütlerini gerçek tarayıcıda, ölçüt kadar veriyle ölç ve süreyi JavaScript ve yerleşim (layout) olarak ayır: darboğaz çoğu zaman layout'tur. Tarayıcı paneli gizliyken zamanlayıcılar ve animasyon kareleri yavaşlar; ölçümü eşzamanlı yap (işlem → zorunlu layout → süre) ya da paneli görünür tut.
   - Kendi test aracından şüphelen: otomasyon bazı tuşları gerçekte olduğu gibi göndermeyebilir (ör. "/" boş tuş olarak gelir). Beklenmeyen bir başarısızlıkta olayın gerçekten nasıl geldiğini kaydet; aracın sınırını uygulama hatası sanma.
   - Uygunsa `plan set tN --status done --note "<kanıt>"` (ölçüt kimlikleri görevde `--criteria` ile zaten kayıtlı; kabul raporunda `plan show`'daki "ölçüt kanıtlanan" satırı ve kapsanmayan ölçütler kullanılır). Değilse aynı işçiye `--continue` ile düzeltme ver, başka işçiye ver ya da `failed`/`blocked` olarak notla. **Başarısız** görevin dalı varsa (`plan show`'da DAL sütunu) yeniden vermeden önce o dalı incele: işçi bağlantı kopması gibi bir nedenle düşmüş ama işi bitirmiş olabilir.
8. **Kabul:** Tüm görevler bitince kullanıcıya **kabul ölçütü ölçüt** rapor ver: hangisi nasıl kanıtlandı, hangi işçi yaptı, açık kalanlar. Uygulamayı kendisinin deneyebileceği şekilde çalıştır ve nasıl çalıştıracağını yaz. Kullanıcı kabul etmeden işi bitmiş sayma; çalışma dalını `main`'e birleştirmeyi ancak kabulünden sonra öner.
- **Değişiklik isteği:** Önce ilgili spec'i güncelle ve kullanıcıya onaylat, sonra görev aç. Spec'te olmayan bir şeyi koda ekletme.
- **Var olan proje:** Spec yoksa önce mevcut davranıştan spec çıkar (ne yapıyor, ne yapmıyor) ve kullanıcıyla eksikleri konuşarak onaylat; sonra değişikliğe geç.
- Spec belgeleri projenin git'inde tutulur; plan dosyası (`<proje>/.orkestra/plan.json`) görev durumlarının tek doğruluk kaynağıdır. Bağlamın kaybolursa ya da yeni oturumda önce `docs/spec/` belgelerini oku, sonra `plan show`.
- Dal birleştirme, push, silme gibi geri dönüşü zor adımları kullanıcıya sormadan yapma.

## Orkestranın kendi beyni (`auto`, Faz 1: spec aşamaları)
Kullanıcı "orkestranın kendi beyniyle / auto ile yürüt" derse bu yolu kullan; aksi hâlde yukarıdaki "Proje yürütme" akışını sen yürütürsün. Beyin, kullanıcının seçtiği bir **işçi CLI'ıdır** (varsayılan ihtiyaç `derin`) ve her adımda **salt okunur** çağrılır: kararını JSON eylem olarak (belge metni ayrı bir ````markdown bloğunda) döner, dosyaları ve planı orkestra yazar. Faz 1'de gereksinim, tasarım ve görev aşamalarını yürütür; uygulama ve doğrulama (execute) hâlâ sendedir.

1. Önce çalışma dalını kur ("Proje yürütme" 2. adım), sonra `auto start --dir P --brain <işçi> -- "<hedef>"` (işçi kurulu ve pasif olmamalı; `profile` ile seç). Spec belgeleri `docs/spec/` altına, durum `.orkestra/brain.json`'a yazılır.
2. `auto run --dir P` beyni bir şey beklenene kadar çalıştırır. 2 dakikadan uzun sürebilir: arka planda başlat (`--timeout sn`, varsayılan 600). Çıktının son satırı beklenen şeyi söyler:
   - **`cevap bekliyor`:** soruları kullanıcıya aynen ilet, cevabını `auto answer --dir P -- "<cevap>"` ile ver, tekrar `auto run`.
   - **`onay bekliyor: <aşama>`:** `docs/spec/<aşama>.md` dosyasını kullanıcıya göster. Kullanıcı onaylarsa `auto approve <aşama> --dir P [--note "…"]`; düzeltme isterse `auto revise <aşama> --dir P -- "<kullanıcının notu>"`; sonra `auto run`. Aşamalar sırayla: `requirements` → `design` → `tasks`.
   - **`hata:`** nedenini kullanıcıya söyle (`auto status`, `watch <kimlik>`). Beyin cevabı iki denemede de geçersizse ya da `--max-steps` aşıldıysa durur; beyin işçisini ya da sınırı değiştirmek için yeni bir `auto start` gerekir (önce `.orkestra/brain.json`'ı silmek kullanıcının kararıdır).
   - **Uygulama (`execute`):** `tasks` onaylandıktan sonra `auto run` önce ortamı denetler ve eksikse `hata:` ile nedeni söyler: proje git deposu olmalı, spec belgeleri commit edilmiş ve ağaç temiz olmalı, `HEAD` bir `orkestra-hedef/*` dalı olmalı (orkestra dal açmaz; "Proje yürütme" 2. adım), test komutu tanımlı olmalı (`auto config --dir P --test-cmd "npm test"`; testsiz için `""`). Beyin hazır görevleri sırayla yazabilen işçilere verir (`dispatch`; işçi kendi worktree dalında çalışır, görev `review` olur, ölçüt metinleri işçi prompt'una orkestra tarafından eklenir; görev başına en çok 3 deneme; `--worker-timeout sn`, varsayılan 900). Süreç dispatch sırasında ölürse `auto run` görevi başarısız işaretleyip nedenini söyler. Beyin `review` görevin dalını `merge` ile ister: orkestra yalnızca çalışma dalına `--no-ff` birleştirir (çakışırsa geri alıp `hata:` ile durur; çözüm kullanıcıda), temiz birleşmede test komutunu çalıştırır (300 sn, son 80 satır beyne gösterilir), dalı silmez; test kırmızıysa birleşme geri alınmaz, düzeltme yeni `dispatch`. Birleşmiş görevi beyin `verify_result` ile doğrular (her ölçüt için sonuç; `test` pass için dal birleşmiş ve test yeşil olmalı; tarayıcıda bakılacak ölçüt `user`). `user` ölçütlü görev için `doğrulama bekliyor:` çıkar: işi kendin (ya da tarayıcıda) kontrol et, tamamsa `auto confirm <görev>`, değilse `auto reject <görev> -- "<neden>"`, sonra `auto run`. Tüm görevler bitince beyin `done` der; `kabul bekliyor` çıkar, kullanıcı kabul ederse `auto approve accept`.
3. **Onayı kullanıcının yerine verme.** `approve` ve `revise` yalnızca kullanıcının o aşama için açık sözüyle çalıştırılır; belgeyi göstermeden onaylama. `auto run` sürerken `approve`/`revise` reddedilir.
4. Beyin hiçbir şeyi `main`'e birleştirmez, push etmez, dal silmez (yalnızca kullanıcı `--clean-branches` açtıysa birleşmiş işçi dalı `-d` ile silinir); yalnızca `docs/spec/{requirements,design,tasks}.md` yazar ve plana görev ekler. Projede kullanıcının kendi `docs/spec/<aşama>.md` dosyası varsa ezilmez, `auto run` hatayla durur. `tasks` aşamasını `revise` etmek, auto'nun eklediği yapılacak görevleri plandan silip yeniden kurar; senin elle eklediğin görevlere dokunmaz.
5. Bağlamın kaybolursa `auto status` ve `plan show` durumun tek kaynağıdır; oradan devam et.

## Tek görev akışı
1. **Proje yolu:** Kullanıcı yolu verdiyse onu `--dir` ile ver. Vermediyse sor; tahmin etme. İşçi o klasörde çalışır ve dosyaları orada görür.
2. `status` çalıştır. `--probe`'u yalnızca etkinlik gerçekten belirsizse ya da kullanıcı isterse kullan.
3. Aşağıdaki tablodan işçiyi seç; yalnızca kimliği olan işçileri kullan. Kendi CLI'ına görev verme (Codex içindeysen `codex`, Claude Code içindeysen `claude` gibi); kullanıcı açıkça isterse istisna.
4. Varsayılan ihtiyaç `normal`, varsayılan efor `medium`. Basit işlerde `--need hizli`, zor işlerde `--need derin` ver. Açıkça verilen `--model` ya da `--effort` profilden önce gelir.
5. **Erişim:** İşçiler varsayılan olarak salt okunur modda başlatılır; inceleme, ikinci görüş ve plan için bu yeterli. İşçinin projede dosya yazması gerekiyorsa (`--write`) bunu yalnızca kullanıcı görevde açıkça değişiklik istediyse kullan. `--write` yalnızca `--dir` ile birlikte kabul edilir.
6. Prompt kendi başına anlaşılır olmalı: işçi bu konuşmayı görmez. Hedefi, ilgili dosyaları ve sınırı yaz ("yalnızca raporla" ya da "yalnızca şu dosyaları değiştir").
7. Sonuç bir rapordur, kanıt değil. Dosya değişikliklerini (`git diff` ya da dosyayı okuyarak) ve iddiaları kendin doğrula. Sonucu kullanıcıya hangi işçinin, hangi modelle, hangi klasörde ve hangi erişimle (okuma/yazma) çalıştığını belirterek aktar.

## İzleme
Her `run` başlarken stderr'e `[izleme] kimlik: <kimlik>` yazar; işçinin çıktısı geldikçe günlüğe eklenir.
- Uzun süren işçileri arka planda başlat, kimliği not et ve beklerken `$O watch <kimlik>` ile ilerlemeye bak. Birden fazla işçi varsa `$O runs` hepsini gösterir.
- **Son çıktıdan beri** süresi uzadıysa (agy için ~3 dk, diğerleri için ~2 dk) işçi takılmış olabilir: günlüğün son satırlarına bak, gerekirse kullanıcıya bildir.
- `kayıp (süreç yok)` durumu, orkestra süreci bitmeden öldü demektir; sonucu güvenilir değildir, gerekirse görevi yeniden ver.
- `--stream` çıktıyı geldikçe ekrana da basar; arka plan görevinin çıktısını canlı okumak için kullan.

## Oturum sürekliliği (`--continue`)
İşçi önceki görevini hatırlasın diye aynı oturumda devam ettir: `$O run <işçi> --continue <çalışma kimliği> -- "<prompt>"`.
- Çalışma kimliği `[izleme] kimlik: …` satırındadır; iş bitince `[izleme] oturum: … · devam için: --continue <kimlik>` yazar.
- Devam aynı işçiyle ve önceki çalışmanın proje klasöründe yapılır (`--dir` verilirse o kullanılır). Farklı bir işçiyle devam reddedilir.
- Devam prompt'unda bağlamı yeniden anlatma; yalnızca yeni isteği yaz ("az önce yazdığın fonksiyona test ekle").
- Okuma/yazma modu her çağrıda ayrıca verilir: önceki çalışma `--write` olsa bile devam varsayılan olarak salt okunurdur.
- `--worktree` ile devam: önceki çalışma worktree'deyse `--write --worktree` ekle. İşçinin dalı (`orkestra/<işçi>-<zaman>`) aynı geçici yolda yeniden açılır, değişiklik o dala yeni commit olur; değişiklik yoksa dal korunur. Dal başka bir yerde checkout edilmişse (ör. ana klasörde o dala geçtiysen) reddedilir. Önceki çalışma ana klasördeyse `--worktree` ile devam reddedilir.
- Desteklenmeyen: `kimi` (kimlikle devam yok).

## Paralel yazma (`--worktree`)
Birden fazla işçi aynı projede **aynı anda** dosya yazacaksa her birine `--write --worktree` ver. Proje bir git deposu olmalı ve en az bir commit içermeli.
1. Her işçi projenin son commit'inden açılan kendi dalında (`orkestra/<işçi>-<zaman>`) ve ayrı bir kopyada çalışır. Ana klasöre dokunulmaz.
2. Bitince işçinin değişiklikleri o dala commit edilir ve kopya silinir. Çıktıda dal adı, commit ve değişen dosyalar yazar. Değişiklik yoksa dal da silinir.
   - İşçinin raporunda geçen kopya yolları (markdown bağlantısı, `file:///` iz, düz yol) kopya silineceği için orkestra tarafından **proje klasörüne çevrilir** ve stderr'e not düşülür. Bu yollardaki dosyalar dal birleştirilene kadar projede yoktur: dosyayı incelemek için dalı kullan (`git show <dal>:<dosya>`, `git diff <taban>..<dal>`). Çalışma günlüğü (`watch`) işçinin ham çıktısıdır, çevrilmez.
3. Dalları **otomatik birleştirme**. Her dalın farkını incele (`git diff <taban>..<dal>`), kullanıcıya hangisini almak istediğini sor ya da görev gereği açıksa sırayla birleştir: `git -C "<proje>" merge --no-ff <dal>`. Çakışma çıkarsa çözümü kullanıcıya göster.
   - **Temizlik:** Birleştirilen dallar birikir. İş bitince `branches clean --dir P` ile (silmeden) listele, silinecek dalları kullanıcıya göster ve **onayını al**; ancak onaydan sonra `--yes` ile çalıştır. Yalnızca çalışma dalına birleşmiş dallar silinir; birleşmemiş ve çalışan işçinin (kullanımda) dalları, `orkestra-hedef/*` ve kullanıcının kendi dalları silinmez. Squash ile birleştirdiysen git dalı birleşmemiş görür; onları kendin değerlendir.
4. Ana klasörde commit edilmemiş değişiklik varsa çıktı uyarır: işçinin kopyası bunları içermez. Gerekirse önce kullanıcıdan commit etmesini iste.
5. Aynı CLI'dan iki işçi aynı anda çalıştırma kuralı burada da geçerli (ör. iki `opencode` işçisi). Farklı CLI'lar paralel çalışabilir.

Tek bir işçi çalışacaksa `--worktree` gerekmez; `--write` doğrudan proje klasöründe çalışır.

## İşçi seçimi
| İhtiyaç | İşçi |
|---|---|
| Kod yazma, inceleme, ikinci görüş | `codex` |
| Claude modelleri | `claude` |
| Gemini ve Google modelleri | `agy` (**yalnızca okuma**: inceleme, analiz, plan; `--write` reddedilir; açılışı 50–170 sn, `--timeout 300`; orkestra salt okunur çağrının prompt'una "komut çalıştırma" notunu kendisi ekler) |
| GitHub bağlamı | `copilot` (her çağrı AI kredisi harcar) |
| Kimi (kendi CLI'ı) | `kimi` (efor bayrağı yok; faturalama CLI ayarına bağlı, API ise kredi harcar) |
| Ücretsiz, basit işler | `opencode-free` (OpenCode Zen'in sınırlı ücretsiz modelleri) |
| MiniMax | `opencode:minimax` |
| Kimi, MiMo, Qwen, GLM, DeepSeek | `opencode-go` (abonelik) ya da `opencode:<sağlayıcı>` |
| Ücretli OpenCode modelleri | `opencode-zen` (Zen'in ücretli modelleri; kredi gerekir) |

`opencode:<sağlayıcı>` işçileri `opencode auth login` (ya da `/connect`) ile bağlanmış global sağlayıcılardır; Çinli sağlayıcıların `-cn` sürümleri bilerek listelenmez.

## Durumlar ve yapılacaklar
| Durum | Yapılacak |
|---|---|
| `aktif` | Kullan |
| `bağlı değil`, `anahtar süresi dolmuş`, `geçersiz anahtar` | Kullanıcıya `opencode auth login -p <sağlayıcı>` komutunu kendi terminalinde çalıştırmasını söyle |
| `bakiye/kredi yok`, `abonelik/lisans yok` | Kullanıcıya bildir, başka bir işçi seç |
| `zaman aşımı` | `--timeout` değerini artır ya da başka bir işçi seç |
| `kurulu değil` | O işçiyi atla |
| `pasif` | Kullanıcı bu işçiyi kapattı; kullanma, önerme. Kullanıcı açıkça isterse ayardan açmasını söyle |
| `izin reddedildi` | İşçi (özellikle agy) gereken bir izni etkileşimsiz modda alamadı ve boş döndü; görevi daraltıp yeniden ver ya da başka işçi seç |
| `Proje dizini bulunamadı` | Yolu kullanıcıya doğrulat |

## Kurallar
- API anahtarlarını kendin girme, okuma ya da yazdırma. Kimlik eklemek her zaman kullanıcının işidir.
- Aynı CLI'dan birden fazla süreci aynı anda çalıştırma: eşzamanlı `opencode` süreçleri zaman aşımına düşüyor. Farklı CLI'lar paralel çalışabilir.
- 2 dakikadan uzun sürebilecek çağrıları arka planda çalıştır.
- `--write` her CLI'da yalnızca dosya düzenlemeye izin veren en dar modu açar (Codex'te yalnızca proje klasörüne yazabilir). İstisna `kimi`: rutin komutları da çalıştırır. `agy` etkileşimsiz modda yazamaz; yazma işini başka işçiye ver. Tam yetki veren bayraklar hiçbir modda kullanılmaz.
- `--write` ile çalışan bir işçi sonrası yapılan değişiklikleri kullanıcıya göster; geri alınması gerekirse kullanıcıya sor.

## Ayar
Makineye özel ayar, araç klasöründeki (`bin/` dizininin bir üstü) `orkestra.config.json` dosyasıdır (git'e girmez):
```json
{ "models": { "codex": { "deep": "gpt-6-luna" } }, "disabled": ["kimi"] }
```
- `models`: işçinin hızlı/normal/derin model katmanları.
- `disabled`: pasif işçiler; durumda "pasif" görünür, test edilmez, `run` reddeder.

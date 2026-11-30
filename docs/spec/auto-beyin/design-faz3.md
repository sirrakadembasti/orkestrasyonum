# `auto` — Faz 3 tasarımı (üç ertelenen iş)

Durum: **onaylandı** (2026-11-30, kullanıcı: A, B, C). Yapım sırası: C → A → B. **Üçü de yapıldı** (2026-11-30). Faz 2: [design-faz2.md](design-faz2.md). Her bölüm bağımsızdır; onaylanan bölümler ayrı görev olarak yapılır (kırmızı test önce).

## A. `serve` — uygulamayı ayağa kaldırıp HTTP ile yoklama
**Amaç:** `user` olarak sana kalan ölçütlerin bir kısmını (sayfa açılıyor mu, beklenen metin var mı) orkestra kendisi kontrol etsin.

**Dürüst sınır:** Tarayıcı açılmaz, JavaScript çalışmaz. Yalnızca HTTP yanıtı (durum kodu + metin) görülür. "Düğmeye tıklayınca renk değişir", görünüm, animasyon gibi ölçütler `user` kalır.

- **Komut:** `auto config --dir P --serve-cmd "npm start" --serve-url "http://localhost:3000"` (ikisi de **senin verdiğin** değerler; beyin komut ya da adres uyduramaz). Yoksa `probe` eylemi reddedilir. Statik bir `index.html` için komut verilmeyebilir; bu durumda `--serve-cmd ""` ve `--serve-url "file"` yerine Faz 3'te yalnızca komutlu sunucu desteklenir.
- **Yeni eylem `probe`:** `{ "type": "probe", "task": "t2", "checks": [{ "path": "/", "contains": "Renk değiştir" }] }`. Görev `review` olmalı ve dalı çalışma dalına birleşmiş olmalı; cevabın son eylemi.
- **Orkestra yapar:** `serveCmd`'i proje klasöründe başlatır, `serveUrl` yanıt verene dek en çok 30 sn bekler, her `path` için GET atar, durum kodu ve gövdenin ilk 2000 karakterini toplar, `contains` metnini arar, süreç ağacını öldürür. Sonuç `execute.probe`'a yazılır ve sonraki istemde beyne gösterilir.
- **Kanıt değeri:** `verify_result`'ta `kind: "probe"` ölçütü için `pass`, yalnızca aynı görev için son `probe`'un ilgili kontrolü geçtiyse kabul edilir (`test` türündeki şarta benzer). `user` hâlâ kullanıcıya bırakılır.
- **Güvenlik:** Yalnızca `localhost`/`127.0.0.1` adresleri; sunucu yalnızca probe süresince çalışır; çıktının son 80 satırı saklanır.

## B. Paralel `dispatch` (farklı CLI'larla)
**Amaç:** Bağımsız iki görev aynı anda ilerlesin.

- **Ayar:** `auto config --dir P --parallel 2` (varsayılan 1 = bugünkü sıralı davranış; üst sınır 3).
- **Kural:** Bir cevapta en çok `parallel` kadar `dispatch` verilebilir ve hepsi cevabın son eylemleridir. Her biri hazır görev olmalı, **farklı işçi CLI'ı** kullanmalı (aynı CLI'dan iki süreç çalıştırılmaz kuralı sürer) ve görevler birbirine bağımlı olmamalı. `merge`/`verify_result` ile birlikte verilmez.
- **Çalışma:** Hepsi bitince döngü sürer. `execute.current` bir listeye dönüşür (eski tek kayıt okunurken liste sayılır); süreç ölürse kurtarma listedeki her görev için çalışır.
- **Birleştirme sıralı kalır:** Çakışma riski nedeniyle `merge` her zaman tek tek; çakışma bugünkü gibi `merge --abort` + `hata:`.
- **Risk:** İki işçi aynı dosyaya dokunursa çakışma birleştirmede çıkar; önlem beynin görevleri dosyalarına göre ayırmasıdır (isteme eklenir), orkestra bunu denetleyemez.

## C. Birleşen işçi dalının otomatik silinmesi
**Amaç:** `branches clean` elle çalıştırılmasın. **Dal silmek geri dönüşü zor bir adım olduğu için varsayılan kapalıdır.**

- **Ayar:** `auto config --dir P --clean-branches` (yalnızca bunu verirsen açılır; `--no-clean-branches` kapatır).
- **Koşul:** Görev `done` olduğunda, dalı çalışma dalına birleşmişse ve `orkestra/*` işçi dalıysa orkestra `git branch -d <dal>` çalıştırır. `-d` zaten yalnızca birleşmiş dalı siler; `-D`, `main`/`master`, çalışma dalı ve `orkestra-hedef/*` asla silinmez. Hata olursa sessizce atlar, günlüğe yazar.
- **İz:** Görevin `branch` alanı planda kalır; silme `log`'a yazılır.
- **Güvenlik kuralı değişikliği:** CLAUDE.md'deki "auto dal silmez" cümlesi "yalnızca `--clean-branches` açıksa, birleşmiş `orkestra/*` işçi dalını `-d` ile siler" olur.

## Test stratejisi
- A: yerel sahte sunucu (node `http`) ile kırmızı testler: komut verilmemişken `probe` reddi, yanıt veren/vermeyen sunucu, `contains` geçti/kaldı, süreç sonlandırma, `kind: "probe"` kabulü ve reddi.
- B: sahte CLI'larla iki dispatch'in aynı anda çalıştığı (zaman damgası örtüşmesi), aynı CLI'ın reddi, bağımlı görevin reddi, süreç ölünce iki görev için kurtarma.
- C: kapalıyken dal kalır; açıkken birleşmiş dal silinir, birleşmemiş ve `-d` reddi durumunda kalır, çalışma dalı ve `main` dokunulmaz.
- Üçü için de gerçek `claude` beyniyle küçük bir projede deneme.

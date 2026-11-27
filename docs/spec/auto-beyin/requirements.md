# Orkestranın kendi yönettiği beyin (`auto`) — gereksinimler

Durum: **onaylandı** (2026-11-27, kullanıcı). İki faz: Faz 1 spec aşamaları (**bitti**), Faz 2 uygulama ve doğrulama (O-7, O-8; tasarımı yok).

## Hikâye
Kullanıcı olarak, bir hedefi orkestraya verip yalnızca onay noktalarında devreye girmek isterim. Planlama, iş dağıtma ve doğrulama döngüsü bir sohbet ajanının açık kalmasına bağlı olmasın.

## Çalışma modeli
- Beyin, kullanıcının seçtiği bir **işçi CLI'ıdır** (ör. `claude`); API anahtarı kullanılmaz, model doğrudan API ile çağrılmaz.
- Beyin **hep salt okunur** çağrılır. Her adımda orkestra durumu verir (hedef, aşama, spec belgeleri, plan, doğrulama listesi, profil, karar günlüğü); beyin yalnızca tanımlı eylemleri içeren tek bir JSON bloğu döner; orkestra eylemi doğrular ve kendisi uygular.
- Beyin dosya yazamaz, komut çalıştıramaz, anahtarlara erişemez.
- Özerklik: **onay noktalarıyla**. Onay `.orkestra/brain.json` + komutla alınır (terminal sorusu yok).
- Tarayıcı gerektiren ölçütleri kullanıcı/sohbet ajanı doğrular.

## Gereksinimler
Faz 1: O-1…O-6, O-9, O-10, O-11 (spec kısmı). Faz 2: O-7, O-8.

- **O-1 Başlatma:** `auto start --dir P --brain <işçi> -- "<hedef>"` projede `.orkestra/brain.json` oluşturur (hedef, beyin işçisi, aşama `requirements`) ve plan yoksa `plan init` yapar. Beyin işçisi hazır değilse ya da projede zaten bir `auto` varsa reddedilir.
- **O-2 Aşamalar:** `requirements` → `design` → `tasks` → `execute` → `accept`. İlk üç aşama ve kabul **kullanıcı onayı ister**; `execute` onaysız ilerler. Onaysız aşama atlanmaz.
- **O-3 Döngü:** `auto run --dir P` mevcut aşamayı ilerletir; kullanıcı beklenirken, hata olduğunda ya da iş bitince durur. Durma nedeni her zaman açıkça yazılır.
- **O-4 Eylemler:** `write_spec` (yalnızca `docs/spec/requirements.md`, `design.md`, `tasks.md`), `plan_add`, `plan_set`, `dispatch`, `merge`, `verify_result`, `ask_user`, `done`. Şemaya uymayan çıktı için bir kez düzeltme istenir, yine uymazsa döngü nedenini yazıp durur. `dispatch` mevcut kuralların hepsine tabidir (`assertCanWrite`, aynı CLI'dan paralel yok, pasif işçiler).
- **O-5 Onay:** Aşama belgesi yazılınca döngü "onay bekliyor" der ve neyi okuyacağını söyler. `auto approve <aşama>` sonrakine geçirir; `auto revise <aşama> -- "<not>"` notu beyne verip belgeyi yeniden yazdırır. Kararlar `brain.json`'a kaydedilir.
- **O-6 Görüşme:** Gereksinim aşamasında beyin `ask_user` ile soru sorabilir; döngü durur, `auto answer -- "<cevap>"` ile devam eder.
- **O-7 Uygulama ve doğrulama (Faz 2):** `execute`'ta beyin hazır görevleri `dispatch` eder, biten görev `review` olur, beyin `plan verify` listesindeki ölçütleri yoklar. Testle doğrulanabilen ölçütler için orkestra projenin `npm test` komutunu kendisi çalıştırıp çıktıyı beyne verir. Tarayıcı gerektiren ölçütler "kullanıcı doğrulaması bekliyor" olarak işaretlenir ve döngü durur; kullanıcı `auto confirm <görev>` der.
- **O-8 Sınırlar (Faz 2):** `--max-steps` (varsayılan 40) aşılınca durur. Hiçbir adım `main`'e birleştirmez, push etmez, dal silmez. İşler SKILL.md'deki gibi `orkestra-hedef/<hedef>` çalışma dalında yürür.
- **O-9 Kalıcılık:** Her adım karar günlüğüne yazılır; süreç ölürse `auto run` kaldığı yerden sürer. Aynı projede iki `auto run` kilitle engellenir.
- **O-10 Şeffaflık:** `auto status` aşama, bekleme nedeni, son kararlar ve adım sayısını gösterir; `--json` destekler.
- **O-11 Belgeler:** SKILL.md ve README'ye `auto` bölümü eklenir; sohbet ajanıyla yürütme (bugünkü akış) olduğu gibi çalışmaya devam eder.

## Kapsam dışı
API ile doğrudan model çağrısı, tarayıcı otomasyonu, `main`'e otomatik birleştirme ve push, birden çok beyin, plugin.

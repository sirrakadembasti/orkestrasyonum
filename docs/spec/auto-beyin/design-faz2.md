# `auto` — Faz 2 tasarımı (uygulama ve doğrulama)

Durum: **onaylandı** (2026-11-30, kullanıcı). Gereksinimler: [requirements.md](requirements.md) O-7, O-8 (O-4'ün `dispatch`, `merge`, `verify_result`, `plan_set`, `done` eylemleri). Faz 1: [design.md](design.md).

## Kararlar (kullanıcı seçti, 2026-11-30)
- **Sıralı:** bir adımda en fazla bir işçi çalışır. Paralellik kapsam dışı; tasarım ona açık (aşağıda "Sonraya").
- **Birleştirmeyi orkestra yapar** (beyin `merge` ister): yalnızca çalışma dalına, `--no-ff`; çakışmada geri alır ve durur.
- **Test komutunu kullanıcı verir:** `auto start --test-cmd "<komut>"`; beyin komut uyduramaz.
- **Ölçüt türünü beyin doğrularken işaretler** (`test` ya da `kullanıcı`); spec biçimi değişmez.

## Ek durum (`brain.json`)
```json
{ "testCmd": "npm test",
  "execute": {
    "workBranch": "orkestra-hedef/not-uygulamasi",
    "current": { "task": "t3", "run": "<çalışma kimliği>", "startedAt": "..." },
    "attempts": { "t3": 2 },
    "tests": { "at": "...", "branch": "...", "head": "<commit>", "exit": 0, "tail": "<son 80 satır>", "afterMerge": "t3" },
    "userChecks": { "t3": [ { "criterion": "G-2.3", "how": "tarayıcıda boş listeyi aç" } ] } } }
```
`waiting` türleri genişler: `confirm` (`{type:"confirm", task, items:[...]}` — kullanıcı doğrulaması), `approval` (`stage:"accept"`). `testCmd` yoksa `auto start` onu `package.json`'daki `npm test` için **önerir** ve yazdırır; kullanıcı vermeden test çalıştırılmaz (test gerektiren `pass` kabul edilmez).

## Başlangıç koşulları (`execute` aşamasının ilk adımı)
`tasks` onaylanınca aşama `execute` olur. `auto run` şunları denetler; biri sağlanmazsa `waiting: error` ve çözüm komutu yazılır:
1. Proje git deposu ve en az bir commit var.
2. `HEAD` bir `orkestra-hedef/*` dalı (orkestra dal **açmaz**; `main`/`master`/başka dalda çalışmaz). Dal adı `execute.workBranch`'e yazılır; sonraki her adımda `HEAD` bu dal olmalı.
3. Çalışma ağacı temiz (`.orkestra/` hariç); değilse kullanıcının commit etmesi istenir.
4. `testCmd` tanımlı ya da kullanıcı "testsiz" demek için `--test-cmd ""` vermiş.

## Bir adım (execute)
1. Orkestra prompt'u kurar: hedef, plan tablosu (durum, bağımlılık, işçi, deneme sayısı), **hazır** görevler, **review** görevlerin `plan verify` listesi (ölçüt metinleriyle), son test çıktısı kuyruğu, işçi profili (`profile`), karar günlüğünün son 10 kaydı, sahip olunan spec belgelerinin yolları. Cevap biçimi Faz 1 gibi: tek ` ```json ` bloğu; uzun metin ayrı bloktadır.
2. Beyin salt okunur çağrılır; eylemler doğrulanıp **sırayla** uygulanır. Bir adımda en fazla bir `dispatch` olur (sıralı) ve `dispatch` ya da `merge` eylemi cevabın son işlem eylemidir (arkasına eylem gelmez).
3. Doğrulama hatasında Faz 1'deki gibi tek düzeltme adımı; olmazsa `waiting: error`.

### Eylemler ve kuralları
| Eylem | Alanlar | Doğrulama / etki |
|---|---|---|
| `dispatch` | `task`, `worker`, `prompt`, `continue`? | Görev `todo` ve bağımlılıkları `done`; işçi hazır ve `canWrite`, pasif değil; `attempts[task] < 3`. Orkestra `prompt`'un **önüne** görevin ölçütlerinin tam metnini, okunacak spec yollarını ve "önce her ölçüt için test yaz" kuralını koyar (beyin unutsa da gider). Çalışma `--write --worktree --task <görev>` ile çalışır; `continue` verilmişse aynı görevin önceki çalışması için `--continue … --write --worktree` (oturum işçinin dalında sürer). İşçi bitince görev `review`, dalı kaydedilir; işçi başarısızsa görev `failed`. |
| `merge` | `task` | Görev `review`, dalı var, çalışma ağacı temiz, `HEAD == workBranch`. `git merge --no-ff <dal>`; çakışırsa `git merge --abort` ve `waiting: error` (hangi dosyalar). Temiz birleşirse orkestra `testCmd`'i çalıştırır (zaman aşımı 300 sn), sonucu `execute.tests`'e yazar ve bir sonraki prompt'a verir. Dal **silinmez**. |
| `verify_result` | `task`, `results:[{criterion, kind:"test"\|"user", status:"pass"\|"fail", evidence}]`, `decision:"done"\|"rework"\|"failed"`, `how`? | `results` görevin **tüm** ölçütlerini kapsamalı (yoksa red). `kind:"test"` + `pass` yalnızca görevin dalı birleşmiş ve son test çalışması (`afterMerge` o görev ya da sonrası) `exit 0` ise kabul edilir. `kind:"user"` ölçütler kullanıcıya bırakılır: görev `review`'da kalır, `waiting: confirm`. `decision:"done"` yalnızca `fail` yoksa ve `user` ölçüt kalmadıysa görevi `done` yapar; `rework` görevi `todo`'ya (nota gerekçe) döndürür; `failed` görevi `failed` yapar. |
| `plan_set` | `task`, `status`: `todo`\|`failed`\|`blocked`, `note` | `done` **yasak** (yalnızca `verify_result`/`confirm` ile). Not eklemek ve engellemek için. |
| `ask_user` | `question` | Faz 1'deki gibi; cevap `auto answer` ile. |
| `done` | `summary` | Tüm görevler `done` ise geçerli; aşama `accept` olur, `waiting: approval accept`. |

Beyin `dispatch` ile bir yazma işi verirken **kendisi dosya yazmaz**; çalışma ve birleştirme yalnızca orkestranın mevcut `run`/git kodundan geçer (`assertCanWrite`, aynı CLI'dan çift süreç yok, pasif işçiler).

## Komutlar
- `auto config --dir P --test-cmd "<komut>"` (T7'de eklendi): test komutunu sonradan verir (`""` = testsiz); `auto start` yalnızca başlangıçta `--test-cmd` alabilir, verilmezse önerisini yazdırır.
- `auto start … [--test-cmd "<komut>"]` (Faz 1 komutuna ek).
- `auto confirm <görev> --dir P [--note "…"]`: yalnızca `waiting: confirm` iken; kullanıcının kendi doğruladığı ölçütleri `pass` sayar, görevi `done` yapar ve döngüyü sürdürmeye hazırlar.
- `auto reject <görev> --dir P -- "<neden>"`: kullanıcı doğrulaması başarısız; görev `todo`'ya döner, neden notlanır ve sonraki prompt'a girer (`rework`).
- `auto approve accept --dir P`: tüm iş kabul; durumu `accept` → bitti. Kullanıcı onayı olmadan çalıştırılmaz.
- `auto status` execute'ta: çalışma dalı, görev durumları özeti, son test sonucu, bekleyen kullanıcı doğrulamaları.

## Sınırlar ve güvenlik (O-8)
- `--max-steps` (varsayılan 40) beyin çağrısı sayısıdır; aşılınca durur. Görev başına en fazla 3 `dispatch`; aşılırsa görev `failed` ve `waiting: error`.
- Hiçbir adım `main`'e birleştirmez, push etmez, dal silmez, `--force`/`reset --hard` kullanmaz; `git merge` yalnızca çalışma dalına ve yalnızca `orkestra/*` işçi dalını alır.
- `testCmd` yalnızca kullanıcının `auto start`'ta verdiği komuttur; proje klasöründe, mevcut ortamla, anahtar okunmadan/yazdırılmadan çalışır; çıktının yalnızca son 80 satırı saklanır.
- Süreç ölürse: `execute.current` doluysa `auto run` o çalışmayı `runs` kaydından okur; bitmemişse görev `failed` ("yarıda kaldı") ve `waiting: error`, işçi dalı varsa korunur. Elle yeniden başlatma kararı kullanıcıdadır.
- Tarayıcı gerektiren ölçüt, beyin onu `user` işaretlediği için kullanıcı `auto confirm`'ine kadar `done` olamaz; beyin kendi başına `done` diyemez.

## Dosyalar
- `orkestra/src/exec.mjs` (yeni): `run` komutunun çekirdeği bin'den ayrılıp kütüphaneye alınır (`executeRun`); `dispatch` ve `bin run` aynı kodu kullanır, davranış değişmez.
- `orkestra/src/auto-exec.mjs` (yeni): execute aşaması — başlangıç koşulları, eylem doğrulama/uygulama, `merge`, test çalıştırma, `confirm/reject`.
- `orkestra/src/brain-prompt.mjs`: execute prompt'u ve eylem şablonları.
- `orkestra/src/auto.mjs`: `STAGE_ACTIONS.execute`, `accept` aşaması, yeni bekleme türleri.
- `orkestra/bin/orkestra.mjs`: `--test-cmd`, `auto confirm|reject`, `auto approve accept`.

## Test stratejisi
Gerçek git deposunda geçici dizinler; sahte CLI'a `FAKE_MODE=worker-write` (cwd'ye dosya yazar, görev numarasına göre) ve `brain` betiği. Kırmızı test örnekleri: dispatch ön koşulları (hazır olmayan görev, pasif işçi, 3 deneme), ölçüt metninin prompt'a eklenmesi, temiz merge + test, **çakışmada abort ve error**, test başarısızken `pass` reddi, `user` ölçütle `confirm` bekleme ve `confirm/reject`, `done` yalnızca tüm görevler bitince, `main`'de başlatılamama, ağaç kirliyken durma, süreç ölünce kurtarma. Gerçek kullanımda: küçük bir hedefle gerçek `claude` beyniyle ve codex işçisiyle `tasks`tan `accept`'e kadar.

## Sonraya
Paralel dispatch (farklı CLI'lar), `serve` ile uygulamayı ayağa kaldırma, kanıtın plana kaydı, `merge` sonrası otomatik dal temizliği (kullanıcı komutu `branches clean` zaten var).

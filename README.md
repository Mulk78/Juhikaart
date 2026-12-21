# Juhikaardi analüüs: paigaldamine telefoni

Rakendus on veebileht, mis töötab Androidi Chrome'is ja paigaldub avakuvale rakendusena. Andmeid ei saadeta kuhugi: kõik jääb telefoni.

## 1. Pane rakendus HTTPS-aadressile

Kaardilugemine USB-lugejaga (WebUSB), "Jaga" menüü ja võrguta töö vajavad HTTPS-aadressi. Lihtsaim viis on GitHub Pages.

1. Loo GitHubis uus hoidla (nt `juhikaart`). Avalik hoidla on tasuta Pagesi jaoks vajalik.
2. Lae hoidlasse **ainult** kausta `juhikaart-veeb` sisu (`index.html`, `app.js`, `core.js` jne). Ära lae sinna `.DDD` faile, APK-sid ega ekraanipilte.
   - Veebis: **Add file → Upload files**, lohista kausta sisu sisse, **Commit changes**.
   - Või GitHub Desktopiga: **File → Add local repository**, vali kaust `juhikaart-veeb`, **Publish repository**.
3. Hoidlas: **Settings → Pages → Build and deployment → Source: Deploy from a branch → `main` / `(root)` → Save**.
4. Minuti pärast on aadress `https://SINU-NIMI.github.io/juhikaart/`.

Kausta `juhikaart-veeb` loob käsk `node tools/make-web.js` ja see sisaldab ainult rakenduse faile.

## 2. Paigalda telefoni

1. Ava aadress Androidi **Chrome'is**.
2. Vajuta menüüs **Paigalda rakendus** (või **Lisa avakuvale**). Rakendus tekib avakuvale oma ikooniga ja avaneb täisekraanil.
3. Failide vastuvõtt: failihalduris vali .DDD fail → **Jaga** → **Juhikaardi analüüs**.

## 3. Kaardi lugemine USB-C lugejaga

1. Ühenda lugeja telefoniga (USB-C), sisesta juhikaart kiibiga ülespoole.
2. Rakenduses: **Loe kaart → Alusta**, vali lugeja Chrome'i aknast ja anna luba.
3. See funktsioon on **katseline**: ma ei ole seda päris telefoniga proovinud. Kui tuleb viga, vajuta **Kopeeri logi** ja saada logi arendajale.

Windowsi arvutis ei saa Chrome lugejat avada (Windows hoiab seda enda draiveri all). Arvutis kasuta `tools\read-card.ps1`.

## 4. APK (Google Play või faili kaudu jagamiseks)

Chrome'i **Paigalda rakendus** teeb juba päris Androidi rakenduse (WebAPK), seega APK-d pole tavaliselt vaja. Kui tahad siiski `.apk` või `.aab` faili:

1. Ava <https://www.pwabuilder.com>, sisesta oma HTTPS-aadress.
2. Vali **Package for stores → Android**, lae pakett alla.
3. Allkirjasta (PWABuilder pakub allkirjastamise võtit) ja installi telefoni või lae Play Console'i.

Märkus: kui rakendus on pakitud APK-sse (Trusted Web Activity), tuleb eraldi kontrollida, kas USB-lugeja luba seal töötab. Kaardilugemiseks on kindlam kasutada Chrome'is paigaldatud versiooni.

## Privaatsus

Hoidlasse tohib panna ainult rakenduse enda faile. Juhikaardi failid sisaldavad isikuandmeid (nimi, kaardi number, sõidukid, tegevused) ja neid ei tohi avalikku hoidlasse panna. Kaustas `juhikaart-analuus` olev `.gitignore` aitab seda vältida.

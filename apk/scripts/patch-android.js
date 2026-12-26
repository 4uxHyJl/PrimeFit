/* Дописывает в сгенерированный Android-проект подпись и номер версии.

   Платформа android/ не хранится в репозитории — её создаёт `cap add android`
   прямо на сборке. Значит, настройки подписи нужно вносить туда же, иначе
   assembleRelease выдаст файл, который телефон откажется ставить.

   Пароли не попадают ни в файл, ни в репозиторий: gradle читает их из
   переменных окружения, которые приходят из секретов GitHub.

   Номер версии берём из номера сборки GitHub: Android требует, чтобы у каждой
   следующей версии он был больше прежнего, иначе обновление не встанет. */
const fs = require('fs');
const path = require('path');

const GRADLE = path.join(__dirname, '..', 'android', 'app', 'build.gradle');

const SIGNING = `    signingConfigs {
        release {
            // Пароли — только из окружения, в файле их нет.
            storeFile file(System.getenv("PF_KEYSTORE_PATH") ?: "primefit.keystore")
            // Ключ собран OpenSSL в формате PKCS12 — говорим об этом прямо, иначе
            // Gradle попробует прочитать его как JKS и сборка упадёт.
            storeType System.getenv("PF_STORE_TYPE") ?: "PKCS12"
            storePassword System.getenv("PF_STORE_PASSWORD")
            keyAlias System.getenv("PF_KEY_ALIAS")
            // В PKCS12 ключ защищён тем же паролем, что и хранилище. Берём именно
            // его: отдельный KEY_PASSWORD тут ни к чему, а опечатка в нём ломает
            // подпись на самой последней задаче — packageRelease.
            keyPassword System.getenv("PF_STORE_PASSWORD") ?: System.getenv("PF_KEY_PASSWORD")
        }
    }
`;

function fail(msg){ console.error(msg); process.exit(1); }

if (!fs.existsSync(GRADLE)) {
  fail('нет android/app/build.gradle — сначала `npx cap add android`');
}

let g = fs.readFileSync(GRADLE, 'utf8');

if (g.includes('PF_KEYSTORE_PATH')) {
  console.log('подпись уже прописана — второй раз не нужно');
} else {
  const at = g.indexOf('buildTypes {');
  if (at < 0) fail('в build.gradle нет блока buildTypes — версия Capacitor изменилась, правь скрипт');
  g = g.slice(0, at) + SIGNING + '    ' + g.slice(at);

  // Внутри release-сборки включаем эту подпись.
  const before = g;
  g = g.replace(/buildTypes\s*\{(\s*)release\s*\{/, (m, ws) =>
    'buildTypes {' + ws + 'release {' + ws + '    signingConfig signingConfigs.release');
  if (g === before) fail('не нашёл блок release внутри buildTypes — версия Capacitor изменилась');
  console.log('подпись прописана');
}

// Версия приложения: имя — из sw.js, номер — из номера сборки.
const code = String(process.env.PF_VERSION_CODE || '').trim();
if (code) {
  const before = g;
  g = g.replace(/versionCode\s+\d+/, 'versionCode ' + code);
  // Проверяем не «изменилось ли», а «то ли теперь»: при повторной сборке по
  // тому же тегу номер уже стоит нужный, и это не повод для предупреждения.
  if (!/versionCode\s+\d+/.test(g)) console.warn('внимание: не нашёл versionCode — номер версии не обновлён');
  else if (g === before) console.log('versionCode уже ' + code);
  else console.log('versionCode: ' + code);
} else {
  console.warn('внимание: PF_VERSION_CODE не задан, останется единица из шаблона');
}

const name = String(process.env.PF_VERSION_NAME || '').trim();
if (name) {
  const before = g;
  g = g.replace(/versionName\s+"[^"]*"/, 'versionName "' + name + '"');
  if (g !== before) console.log('versionName: ' + name);
}

fs.writeFileSync(GRADLE, g);

// ---- Разрешения и значок уведомлений ----
// Манифест и ресурсы Android тоже создаются только на сборке, поэтому правки
// вносим здесь же. Без разрешения на точные будильники Android 12 и новее
// ставит напоминание неточным, а без своего значка показывает серую заглушку.
const MANIFEST = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
const DRAWABLE = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'res', 'drawable');
const ICON_SRC = path.join(__dirname, '..', 'assets', 'notification.png');
const ICON_DST = path.join(DRAWABLE, 'ic_stat_icon.png');

if (!fs.existsSync(MANIFEST)) {
  fail('нет android/app/src/main/AndroidManifest.xml — сначала `npx cap add android`');
}

let man = fs.readFileSync(MANIFEST, 'utf8');
if (man.includes('SCHEDULE_EXACT_ALARM')) {
  console.log('разрешение на точные будильники уже прописано — второй раз не нужно');
} else {
  const at = man.indexOf('<application');
  if (at < 0) fail('в манифесте нет <application> — шаблон Capacitor изменился, правь скрипт');
  man = man.slice(0, at) +
    '    <!-- Точные напоминания. Без этого разрешения Android 12+ вправе\n' +
    '         задержать уведомление о тренировке. Человек может отозвать его\n' +
    '         в любой момент: приложение в этом случае честно говорит об этом. -->\n' +
    '    <uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" />\n\n' +
    man.slice(at);
  fs.writeFileSync(MANIFEST, man);
  console.log('разрешение на точные будильники прописано');
}

if (!fs.existsSync(ICON_SRC)) {
  fail('нет apk/assets/notification.png — запусти `python dev/make_apk_assets.py`');
}
fs.mkdirSync(DRAWABLE, { recursive: true });
fs.copyFileSync(ICON_SRC, ICON_DST);
console.log('значок уведомления скопирован: ic_stat_icon.png, ' + fs.statSync(ICON_DST).size + ' байт');

// Проверяем, что получилось именно то, что нужно.
const check = fs.readFileSync(GRADLE, 'utf8');
const manOk = fs.readFileSync(MANIFEST, 'utf8').includes('SCHEDULE_EXACT_ALARM');
const iconOk = fs.existsSync(ICON_DST) && fs.statSync(ICON_DST).size > 0;
const gradleOk = check.includes('signingConfig signingConfigs.release')
              && check.includes('PF_KEYSTORE_PATH')
              && check.includes('storeType')
              && (!code || check.includes('versionCode ' + code));
if (!gradleOk) console.error('ОШИБКА: build.gradle не получил подпись или номер версии');
if (!manOk) console.error('ОШИБКА: в манифесте нет SCHEDULE_EXACT_ALARM');
if (!iconOk) console.error('ОШИБКА: значок уведомления не на месте');
const ok = gradleOk && manOk && iconOk;
console.log(ok ? 'проект готов к сборке: подпись, версия, разрешения, значок'
               : 'ОШИБКА: правки не применились');
process.exit(ok ? 0 : 1);

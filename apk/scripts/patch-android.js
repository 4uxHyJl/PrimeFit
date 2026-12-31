/* Дописывает в сгенерированный Android-проект подпись, номер версии и
   настройки безопасности.

   Платформа android/ не хранится в репозитории — её создаёт `cap add android`
   прямо на сборке. Значит, настройки подписи нужно вносить туда же, иначе
   assembleRelease выдаст файл, который телефон откажется ставить.

   Пароли не попадают ни в файл, ни в репозиторий: gradle читает их из
   переменных окружения, которые приходят из секретов GitHub.

   Номер версии берём из номера сборки GitHub: Android требует, чтобы у каждой
   следующей версии он был больше прежнего, иначе обновление не встанет.

   Кроме подписи здесь закрываются дыры, которые шаблон Capacitor оставляет
   открытыми по умолчанию:

     android:allowBackup="false"            система не унесёт дневник в своё
                                            хранилище и не восстановит его на
                                            другом устройстве;
     android:usesCleartextTraffic="false"   страница и синхронизация идут по
                                            https, открытый http не нужен;
     debuggable false                       выпуск не отладочный: отладчик к
                                            нему не подключается;
     отладка WebView выключена              к странице внутри приложения
                                            нельзя подключиться отладчиком
                                            (проверяется в capacitor.config.json).

   Скрипт идемпотентный: сборка может запуститься повторно по тому же тегу.
   В конце он сам проверяет, что всё нужное на месте, и падает, если нет. */
const fs = require('fs');
const path = require('path');

// Что именно обязано стоять в собранном проекте — в одном файле, и его же читает
// проверка scripts/check-android.js. Раньше список «запертых» ориентаций был
// записан здесь и в файле сборки по отдельности и успел разойтись: проверка
// считала замком не всё, что считал замком патч.
const REQ = require('./android-requirements.json');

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

// Подпись читается Gradle'ом из окружения (см. SIGNING ниже). В выпускной сборке
// эти переменные выдаются ровно двум шагам: тому, что распаковывает ключ, и тому,
// что запускает assembleRelease. Если кто-нибудь однажды уберёт их из шага сборки
// или снова вынесет на всю работу, ошибку надо показать здесь и сейчас: иначе
// сборка дойдёт до packageRelease и упадёт там невнятным «SigningConfig "release"
// is missing required property "storePassword"», а это самый конец прогона.
// Тестовая сборка (assembleDebug) боевого ключа не получает вовсе — для неё
// проверка не нужна и не делается.
if (process.env.PF_REQUIRE_SIGNING === '1') {
  const missing = ['PF_KEYSTORE_PATH', 'PF_STORE_PASSWORD', 'PF_KEY_ALIAS']
    .filter(n => !String(process.env[n] || '').trim());
  if (missing.length) {
    fail('нет переменных подписи: ' + missing.join(', ') +
         '. Они должны быть в окружении ЭТОГО шага (env у шага, а не у всей работы): ' +
         'иначе пароли подписи увидели бы npm-зависимости и сторонние действия.');
  }
  if (!fs.existsSync(path.join(__dirname, '..', 'android', 'app', String(process.env.PF_KEYSTORE_PATH)))) {
    fail('нет файла ключа android/app/' + process.env.PF_KEYSTORE_PATH +
         ' — его распаковывает шаг «Ключ подписи из секретов»');
  }
}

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

// Выпуск не должен быть отладочным: у отладочной сборки открыт отладчик и
// отключена часть защиты, выкладывать её людям нельзя. Значение ставим явно,
// а не полагаемся на поведение Gradle по умолчанию.
if (/release\s*\{[^}]*debuggable\s+false/.test(g)) {
  console.log('debuggable false уже стоит');
} else if (/release\s*\{[^}]*debuggable\s+true/.test(g)) {
  g = g.replace(/release\s*\{([^}]*?)debuggable\s+true/, 'release {$1debuggable false');
  console.log('debuggable: true → false');
} else {
  const before = g;
  g = g.replace(/buildTypes\s*\{(\s*)release\s*\{/, (m, ws) =>
    'buildTypes {' + ws + 'release {' + ws + '    debuggable false');
  if (g === before) fail('не нашёл блок release внутри buildTypes — версия Capacitor изменилась');
  console.log('debuggable false прописан');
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

// ---- Разрешения, значок уведомлений и жёсткость манифеста ----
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
let manChanged = false;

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
  manChanged = true;
  console.log('разрешение на точные будильники прописано');
}

// Запреты, которые обязаны стоять на <application> в выпуске. Шаблон Capacitor
// приходит с allowBackup="true": система сама выгружает данные приложения в
// облако и восстанавливает их на другом устройстве, а мы такого не обещали и
// не хотим — в дневнике личные записи и фотографии.
// Список и объяснения берутся из scripts/android-requirements.json.
const HARDEN = REQ.applicationAttrs;

function setApplicationAttr(text, attr, value) {
  const tag = (text.match(/<application\b[^>]*>/) || [])[0];
  if (!tag) fail('в манифесте нет <application> — шаблон Capacitor изменился, правь скрипт');
  const re = new RegExp('android:' + attr + '\\s*=\\s*"([^"]*)"');
  const found = tag.match(re);
  if (found) {
    if (found[1] === value) return { text, changed: false, was: found[1] };
    const next = tag.replace(re, 'android:' + attr + '="' + value + '"');
    return { text: text.replace(tag, next), changed: true, was: found[1] };
  }
  // Атрибута нет вовсе — вставляем его первым в теге: так его точно увидит
  // проверка в сборке, где бы он ни оказался в шаблоне Capacitor.
  const next = tag.replace(/<application\b/, '<application android:' + attr + '="' + value + '"');
  return { text: text.replace(tag, next), changed: true, was: null };
}

for (const h of HARDEN) {
  const r = setApplicationAttr(man, h.attr, h.value);
  man = r.text;
  if (r.changed) {
    manChanged = true;
    console.log('android:' + h.attr + ': ' + (r.was === null ? 'не было → ' : r.was + ' → ') +
                h.value + ' — ' + h.why);
  } else {
    console.log('android:' + h.attr + ' уже ' + h.value);
  }
}

// ---- Поворот экрана ----
// Телефон в кармане, на столе и в кровати наклоняется сам, и свободный поворот
// разворачивал приложение в горизонталь без спроса. Ставим portrait жёстко: экран
// стоит вертикально и за телефоном не следует. Повернуть приложение можно только
// осознанным действием системы — кнопкой поворота, которую Android показывает,
// когда телефон повёрнут, а приложение стоит, или системной настройкой приложения
// на новых версиях Android. Разрешения на это не нужно — screenOrientation не
// опасное разрешение.
//
// Атрибут не просто добавляем, а правим: у человека может стоять уже выпущенная
// версия со свободным поворотом (fullSensor) или с запертой горизонталью, и
// обновление обязано поставить вертикаль, а не остаться с прежним поведением.
//
// PWA правится отдельно, полем "orientation": "portrait" в fitness-app/manifest.json.
// Сайт во вкладке браузера не затрагивается: вкладкой управляет система, и
// приложение в ней поворот не задаёт.
const WANT_ORIENTATION = REQ.orientations.want;

function setActivityOrientation(text, value) {
  const tag = (text.match(/<activity\b[^>]*>/g) || [])
    .find(t => /android:name\s*=\s*"[^"]*MainActivity"/.test(t));
  if (!tag) fail('в манифесте нет <activity> с MainActivity — шаблон Capacitor изменился, правь скрипт');
  const re = /android:screenOrientation\s*=\s*"([^"]*)"/;
  const found = tag.match(re);
  if (found) {
    if (found[1] === value) return { text, changed: false, was: found[1] };
    return { text: text.replace(tag, tag.replace(re, 'android:screenOrientation="' + value + '"')),
             changed: true, was: found[1] };
  }
  // Атрибута нет — вставляем сразу после android:name: так его точно увидит
  // проверка в сборке, где бы он ни оказался в шаблоне Capacitor.
  const next = tag.replace(/(android:name\s*=\s*"[^"]*MainActivity")/,
    '$1 android:screenOrientation="' + value + '"');
  return { text: text.replace(tag, next), changed: true, was: null };
}

{
  const o = setActivityOrientation(man, WANT_ORIENTATION);
  man = o.text;
  if (o.changed) {
    manChanged = true;
    console.log('android:screenOrientation: ' + (o.was === null ? 'не было → ' : o.was + ' → ') +
                WANT_ORIENTATION + ' — экран заперт вертикально, поворот только через систему');
  } else {
    console.log('android:screenOrientation уже ' + WANT_ORIENTATION);
  }
}

if (manChanged) fs.writeFileSync(MANIFEST, man);

if (!fs.existsSync(ICON_SRC)) {
  fail('нет apk/assets/notification.png — запусти `python dev/make_apk_assets.py`');
}
fs.mkdirSync(DRAWABLE, { recursive: true });
fs.copyFileSync(ICON_SRC, ICON_DST);
console.log('значок уведомления скопирован: ic_stat_icon.png, ' + fs.statSync(ICON_DST).size + ' байт');

// ---- Отладка WebView ----
// Приложение читает эти настройки из capacitor.config.json. Проверяем исходный
// файл (из него `cap sync` собирает тот, что попадёт внутрь приложения) и, если
// проект уже синхронизирован, — его собственную копию тоже.
function forbidDebugging(file, label) {
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    fail(label + ' не разбирается как JSON: ' + e.message);
  }
  const a = cfg.android || {};
  if (a.webContentsDebuggingEnabled !== false) {
    fail('в ' + label + ' отладка WebView не выключена (android.webContentsDebuggingEnabled = ' +
         JSON.stringify(a.webContentsDebuggingEnabled) + '): в выпуске к странице внутри приложения ' +
         'можно будет подключиться отладчиком. Поставь false.');
  }
  if (a.allowMixedContent !== false) {
    fail('в ' + label + ' разрешено смешанное содержимое (android.allowMixedContent = ' +
         JSON.stringify(a.allowMixedContent) + '): страница открыта по https, и http-вставки в неё не нужны. ' +
         'Поставь false.');
  }
  console.log(label + ': отладка WebView выключена, смешанное содержимое запрещено');
}

const CAPCFG_SRC = path.join(__dirname, '..', 'capacitor.config.json');
if (!fs.existsSync(CAPCFG_SRC)) fail('нет apk/capacitor.config.json — настройки оболочки неизвестны');
forbidDebugging(CAPCFG_SRC, 'apk/capacitor.config.json');

const CAPCFG_BUILT = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'assets', 'capacitor.config.json');
if (fs.existsSync(CAPCFG_BUILT)) {
  forbidDebugging(CAPCFG_BUILT, 'собранный capacitor.config.json');
} else {
  // Здесь это нормально: проект создаётся до `cap sync`, и своя копия настроек
  // появится позже. Её наличие после синхронизации проверяет сама сборка.
  console.log('собранного capacitor.config.json пока нет — это до синхронизации, проверю его в сборке');
}

// Проверяем, что получилось именно то, что нужно. Здесь — быстрая проверка на
// своих же правках; полный разбор атрибутов (а не поиск подстроки) и проверка
// значков приложения — в scripts/check-android.js, её запускает сборка после
// `cap sync`.
const check = fs.readFileSync(GRADLE, 'utf8');
const manOut = fs.readFileSync(MANIFEST, 'utf8');
const LOCKED = new RegExp('android:screenOrientation\\s*=\\s*"(' +
  REQ.orientations.locked.join('|') + ')"');
const manOk = manOut.includes(REQ.requiredPermission)
           && REQ.applicationAttrs.every(r => new RegExp('android:' + r.attr + '\\s*=\\s*"' + r.value + '"').test(manOut))
           && !LOCKED.test(manOut)
           && new RegExp('android:screenOrientation\\s*=\\s*"' + WANT_ORIENTATION + '"').test(manOut);
const iconOk = fs.existsSync(ICON_DST) && fs.statSync(ICON_DST).size > 0;
const gradleOk = check.includes('signingConfig signingConfigs.release')
              && check.includes('PF_KEYSTORE_PATH')
              && check.includes('storeType')
              && /release\s*\{[^}]*debuggable\s+false/.test(check)
              && !/debuggable\s+true/.test(check)
              && (!code || check.includes('versionCode ' + code));
if (!gradleOk) console.error('ОШИБКА: build.gradle не получил подпись, номер версии или debuggable false');
if (!manOk) console.error('ОШИБКА: в манифесте нет ' + REQ.requiredPermission + ', ' +
  REQ.applicationAttrs.map(r => r.attr + '=' + r.value).join(', ') +
  ' или экран снова разворачивается за телефоном (нужен screenOrientation="' + WANT_ORIENTATION + '")');
if (!iconOk) console.error('ОШИБКА: значок уведомления не на месте');
const ok = gradleOk && manOk && iconOk;
console.log(ok ? 'проект готов к сборке: подпись, версия, разрешения, значок, запреты и вертикальный экран на месте'
               : 'ОШИБКА: правки не применились');
process.exit(ok ? 0 : 1);

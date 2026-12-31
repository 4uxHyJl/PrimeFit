/* Проверяет уже созданный и синхронизированный проект Android.

   Повод: проект android/ создаётся на сборке (`cap add android`), потом правится
   scripts/patch-android.js, а потом `cap sync android` может перезаписать файлы
   проекта. Проверять результат поиском подстроки нельзя: атрибут в манифесте
   может стоять не там, где мы думаем, а список «запертых» ориентаций,
   записанный в проверке отдельно от патча, однажды уже разошёлся с ним.

   Поэтому здесь проверяется то же самое, что вносит патч, и по тому же списку
   требований: scripts/android-requirements.json читают оба скрипта. Проверяются
   именно атрибуты элементов, а не текст файла.

   Запуск (обычно из сборки, после `cap sync android`):
     node scripts/check-android.js

   Разбирается и то, чего патч не делает: значки приложения, которые кладёт
   `npx @capacitor/assets generate`, — иначе неудача их сборки проходит молча.
   Без настройки webContentsDebuggingEnabled = false из собранного
   capacitor.config.json приложение не выпускается: это ошибка, а не
   предупреждение. */
const fs = require('fs');
const path = require('path');

const REQ = require('./android-requirements.json');

const APK_DIR = path.join(__dirname, '..');
const ANDROID = path.join(APK_DIR, 'android');
const MANIFEST = path.join(ANDROID, 'app', 'src', 'main', 'AndroidManifest.xml');
const GRADLE = path.join(ANDROID, 'app', 'build.gradle');
const RES = path.join(ANDROID, 'app', 'src', 'main', 'res');
const BUILT_CFG = path.join(ANDROID, 'app', 'src', 'main', 'assets', 'capacitor.config.json');
const SRC_CFG = path.join(APK_DIR, 'capacitor.config.json');
const ICON_SRC = path.join(APK_DIR, 'assets', 'notification.png');
const ICON_DST = path.join(RES, 'drawable', REQ.notificationIcon + '.png');

let fails = 0;
function ok(name, extra) {
  console.log('  OK   ' + name + (extra !== undefined ? '  → ' + extra : ''));
}
function bad(title, name, extra) {
  fails++;
  console.log('  ПРОВАЛ ' + name + (extra !== undefined ? '  → ' + extra : ''));
  // Строка для GitHub: по ней провал видно в «Annotations», а не только в логе.
  console.log('::error title=' + title + '::' + name + (extra !== undefined ? ' — ' + extra : ''));
}
function check(condition, title, name, extra) {
  if (condition) ok(name, extra); else bad(title, name, extra);
  return condition;
}

// ---- разбор XML ----
// Берём элементы и их атрибуты, а не ищем подстроки по всему файлу: подстрока
// может оказаться в комментарии, в чужом элементе или в чужом атрибуте.
function tags(text, name) {
  const out = [];
  const re = new RegExp('<' + name + '(?=[\\s/>])[^>]*>', 'g');
  let m;
  while ((m = re.exec(text))) out.push(m[0]);
  return out;
}
function attrs(tag) {
  const out = {};
  const re = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(tag))) out[m[1]] = m[2];
  return out;
}
const a = (attrMap, name) => attrMap['android:' + name];

// Блок release внутри buildTypes — с учётом вложенных скобок: простое
// [^}]* обрывается на первой же закрывающей скобке и может показать чужой текст.
function releaseBlock(gradle) {
  const bt = gradle.indexOf('buildTypes');
  if (bt < 0) return '';
  const open = gradle.indexOf('{', bt);
  if (open < 0) return '';
  let depth = 0, rel = -1;
  for (let i = open; i < gradle.length; i++) {
    const c = gradle[i];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) break;
      if (depth === 1 && rel < 0 && /release\s*$/.test(gradle.slice(open + 1, i))) rel = i;
    } else if (depth === 1 && rel < 0 && /release\s*$/.test(gradle.slice(open + 1, i))) {
      // начало блока release ещё не открыто — ждём
    }
  }
  const body = gradle.slice(open + 1);
  const m = /release\s*\{/.exec(body);
  if (!m) return '';
  const start = open + 1 + m.index + m[0].length - 1;
  depth = 0;
  for (let i = start; i < gradle.length; i++) {
    if (gradle[i] === '{') depth++;
    else if (gradle[i] === '}') {
      depth--;
      if (depth === 0) return gradle.slice(start + 1, i);
    }
  }
  return '';
}

function pngOk(file) {
  try {
    const b = fs.readFileSync(file);
    return b.length > 8 && b.slice(0, 8).toString('hex') === '89504e470d0a1a0a';
  } catch (e) { return false; }
}

console.log('=== проект Android: ' + ANDROID);
check(fs.existsSync(MANIFEST), 'Нет манифеста',
      'на месте AndroidManifest.xml', MANIFEST);
check(fs.existsSync(GRADLE), 'Нет build.gradle', 'на месте android/app/build.gradle');
if (!fs.existsSync(MANIFEST) || !fs.existsSync(GRADLE)) {
  console.log('\nПРОВЕРЯТЬ НЕЧЕГО: проекта Android нет — сначала `npx cap add android`');
  process.exit(1);
}

// ---- манифест ----
const man = fs.readFileSync(MANIFEST, 'utf8');

const perm = tags(man, 'uses-permission')
  .map(attrs)
  .some(x => a(x, 'name') === REQ.requiredPermission);
check(perm, 'Пропало разрешение',
      'объявлено разрешение ' + REQ.requiredPermission,
      'нужно, иначе Android 12+ вправе задержать напоминание');

const appTags = tags(man, 'application');
check(appTags.length === 1, 'Манифест непонятен',
      'в манифесте ровно один элемент application', appTags.length);
const appAttrs = appTags.length ? attrs(appTags[0]) : {};
const appValues = {};
for (const req of REQ.applicationAttrs) {
  const got = a(appAttrs, req.attr);
  appValues[req.attr] = got;
  check(got === req.value, 'Неверный атрибут application',
        'android:' + req.attr + ' = ' + req.value, 'сейчас ' + JSON.stringify(got) + ' — ' + req.why);
}

const activities = tags(man, 'activity').map(attrs);
const main = activities.find(x => /(^|\.)MainActivity$/.test(a(x, 'name') || '')) ||
             activities.find(x => /MainActivity/.test(a(x, 'name') || ''));
check(!!main, 'Нет главного экрана',
      'в манифесте есть activity MainActivity',
      activities.map(x => a(x, 'name')).join(', ') || 'ни одной activity');
if (main) {
  const got = a(main, 'screenOrientation');
  check(got === REQ.orientations.want, 'Экран заперт вертикально',
        'android:screenOrientation = ' + REQ.orientations.want,
        'сейчас ' + JSON.stringify(got) + ' — ' + REQ.orientations.why);
} else {
  fails++;
}
const locked = activities
  .map(x => ({ name: a(x, 'name'), value: a(x, 'screenOrientation') }))
  .filter(x => REQ.orientations.locked.indexOf(x.value) >= 0);
check(locked.length === 0, 'Поворот не разрешён нигде',
      'ни у одной activity не осталось разрешающей ориентации',
      locked.map(x => x.name + '=' + x.value).join(', ') || 'перечислено значений: ' + REQ.orientations.locked.length);

// ---- build.gradle ----
const gradle = fs.readFileSync(GRADLE, 'utf8');
const release = releaseBlock(gradle);
check(!!release, 'Не нашёлся блок release',
      'в build.gradle есть блок release внутри buildTypes');
check(/signingConfig\s+signingConfigs\.release/.test(release || gradle), 'Нет подписи',
      'release подписывается signingConfigs.release');
check(gradle.includes('PF_KEYSTORE_PATH'), 'Ключ не читается из окружения',
      'ключ берётся из переменной окружения PF_KEYSTORE_PATH, а не из файла в репозитории');
check(gradle.includes('storeType'), 'Не указан тип хранилища',
      'тип хранилища ключа указан явно (PKCS12)');
check(/debuggable\s+false/.test(release), 'Отладочная сборка',
      'в release стоит debuggable false');
check(!/debuggable\s+true/.test(release), 'Отладочная сборка',
      'в release нет debuggable true');

const versionName = (process.env.PF_VERSION_NAME || process.env.PF_VERSION || '').trim();
if (!versionName) {
  // Именно провал, а не «пропустим и промолчим»: без ожидаемого значения
  // сверить versionName нечем, и зелёная проверка означала бы непроверенную
  // версию в файле, который уезжает людям.
  bad('Нечем сверить имя версии', 'имя версии в build.gradle не проверено',
      'PF_VERSION_NAME (или PF_VERSION) не задан — задай его, иначе проверка не выполнена');
} else {
  const m = /versionName\s+"([^"]*)"/.exec(gradle);
  const got = m ? m[1] : null;
  check(got === versionName, 'Неверное имя версии',
        'versionName = ' + versionName, 'сейчас ' + JSON.stringify(got));
}
const versionCode = String(process.env.PF_VERSION_CODE || '').trim();
if (!versionCode) {
  bad('Нечем сверить номер версии', 'номер версии в build.gradle не проверен',
      'PF_VERSION_CODE не задан — без него Android не даст поставить обновление');
} else {
  const m = /versionCode\s+(\d+)/.exec(gradle);
  const got = m ? m[1] : null;
  check(got === versionCode, 'Неверный номер версии',
        'versionCode = ' + versionCode, 'сейчас ' + JSON.stringify(got));
}

// ---- значки ----
const iconSize = fs.existsSync(ICON_DST) ? fs.statSync(ICON_DST).size : 0;
check(iconSize > 0 && pngOk(ICON_DST), 'Пропал значок уведомления',
      'значок уведомления ' + REQ.notificationIcon + '.png на месте', iconSize + ' байт');
if (fs.existsSync(ICON_SRC) && iconSize > 0) {
  check(fs.readFileSync(ICON_SRC).equals(fs.readFileSync(ICON_DST)), 'Чужой значок уведомления',
        'значок уведомления совпадает с apk/assets/notification.png байт в байт');
}

let mipmaps = [];
try {
  mipmaps = fs.readdirSync(RES)
    .filter(n => /^mipmap-/.test(n))
    .map(n => path.join(RES, n, REQ.launcherIcon + '.png'))
    .filter(p => fs.existsSync(p) && fs.statSync(p).size > 0);
} catch (e) { mipmaps = []; }
check(mipmaps.length > 0, 'Нет значка приложения',
      'значок приложения ' + REQ.launcherIcon + '.png лежит в mipmap-*',
      mipmaps.length ? mipmaps.length + ' размеров' : 'ни одного — их кладёт `npx @capacitor/assets generate`');
check(mipmaps.length === 0 || mipmaps.every(p => pngOk(p)), 'Битый значок приложения',
      'все значки приложения — настоящие PNG');

// ---- собранные настройки приложения ----
check(fs.existsSync(SRC_CFG), 'Нет настроек оболочки', 'на месте apk/capacitor.config.json');
check(fs.existsSync(BUILT_CFG), 'Нет собранных настроек',
      'есть собранный capacitor.config.json (его кладёт `cap sync`)', BUILT_CFG);
if (fs.existsSync(BUILT_CFG)) {
  let built = null;
  try { built = JSON.parse(fs.readFileSync(BUILT_CFG, 'utf8')); } catch (e) {
    bad('Настройки не разбираются', 'собранный capacitor.config.json — это JSON', e.message);
  }
  if (built) {
    const an = built.android || {};
    // Здесь именно ошибка, а не предупреждение: без явного false приложение
    // выпускается с открытой отладкой WebView, и это не «надо бы проверить».
    check(an.webContentsDebuggingEnabled === false, 'Отладка WebView включена',
          'в собранных настройках webContentsDebuggingEnabled = false',
          'сейчас ' + JSON.stringify(an.webContentsDebuggingEnabled) +
          ' — с true к странице внутри приложения подключается отладчик');
    check(an.allowMixedContent === false, 'Разрешено смешанное содержимое',
          'в собранных настройках allowMixedContent = false',
          'сейчас ' + JSON.stringify(an.allowMixedContent));
  }
}

console.log('');
if (fails === 0) {
  console.log('ПРОЕКТ ANDROID ГОТОВ К СБОРКЕ: подпись, версия, разрешение, значки, запреты и свободный поворот на месте');
  console.log('проверок провалено: 0');
} else {
  console.log('ЕСТЬ ПРОБЛЕМЫ: ' + fails);
  console.log('проверок провалено: ' + fails);
}
process.exit(fails === 0 ? 0 : 1);
